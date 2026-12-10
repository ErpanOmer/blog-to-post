import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { launchBrowserContext, withPublishLock } from './browser.mjs';

const CREATOR_PUBLISH_URL = 'https://creator.xiaohongshu.com/publish/publish?from=menu&target=image';
const CREATOR_NOTE_MANAGER_URL = 'https://creator.xiaohongshu.com/new/note-manager';

export class XhsBrowserError extends Error {
	constructor(message, { code = 'BROWSER_ERROR', status = 500, traces = [] } = {}) {
		super(message);
		this.name = 'XhsBrowserError';
		this.code = code;
		this.status = status;
		this.traces = traces;
	}
}

function extensionForMime(mimeType) {
	const normalized = String(mimeType || '').toLowerCase();
	if (normalized.includes('png')) return '.png';
	if (normalized.includes('webp')) return '.webp';
	return '.jpg';
}

function stripDataUrlPrefix(input) {
	const trimmed = String(input || '').trim();
	const idx = trimmed.indexOf('base64,');
	return idx >= 0 ? trimmed.slice(idx + 7) : trimmed;
}

async function detectCaptchaOverlay(page) {
	return await page.evaluate(() => {
		const text = document.body?.innerText || '';
		const keywords = ['请完成安全验证', '安全验证', '向右滑动完成拼图', '点击下方图片中', '滑块验证'];
		for (const kw of keywords) {
			if (text.includes(kw)) return kw;
		}
		if (document.querySelector('[class*="captcha"], [id*="captcha"], .red-captcha-slider')) {
			return 'captcha_element';
		}
		return null;
	}).catch(() => null);
}

async function detectLoginRequired(page) {
	const currentUrl = page.url();
	if (/\/login\b/i.test(currentUrl)) return true;
	return await page.evaluate(() => {
		const text = document.body?.innerText || '';
		const hasPhoneLogin = text.includes('手机号登录') && text.includes('获取验证码');
		const hasQrLogin = text.includes('扫码登录') && text.includes('小红书App');
		return hasPhoneLogin || hasQrLogin;
	}).catch(() => false);
}

async function findFirstVisibleLocator(page, selectors, timeoutMs = 4000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		for (const selector of selectors) {
			const locator = page.locator(selector).first();
			const visible = await locator.isVisible().catch(() => false);
			if (visible) return { locator, selector };
		}
		await page.waitForTimeout(200);
	}
	return null;
}

async function switchToImageTabIfNeeded(page, trace) {
	// If image file input is already present and accepts jpg/png (not only video), we're ready.
	const hasImageInput = await page.evaluate(() => {
		const inputs = Array.from(document.querySelectorAll('input[type="file"]'));
		return inputs.some((el) => {
			const accept = (el.getAttribute('accept') || '').toLowerCase();
			return accept.includes('image') || accept.includes('.jpg') || accept.includes('.png');
		});
	}).catch(() => false);
	if (hasImageInput) return;

	const tabSelectors = [
		'.creator-tab:has-text("上传图文")',
		'[role="tab"]:has-text("上传图文")',
		'div.tab:has-text("上传图文")',
		'span:text-is("上传图文")',
		'text="上传图文"',
	];
	const tab = await findFirstVisibleLocator(page, tabSelectors, 6000);
	if (tab) {
		await tab.locator.click({ force: true });
		await page.waitForTimeout(1000);
		trace('xhs_browser_tab_switched', '已切换至「上传图文」发布页', { selector: tab.selector });
	}
}

async function waitForImageUploadsComplete(page, expectedCount, timeoutMs = 90000) {
	const titleSelectors = [
		'input[placeholder*="填写标题"]',
		'input[placeholder*="标题"]',
		'.titleInput input',
		'input.d-text',
	];
	const deadline = Date.now() + timeoutMs;
	let titleVisible = false;

	while (Date.now() < deadline) {
		if (!titleVisible) {
			for (const selector of titleSelectors) {
				if (await page.locator(selector).first().isVisible().catch(() => false)) {
					titleVisible = true;
					break;
				}
			}
		}

		if (titleVisible) {
			const uploadState = await page.evaluate((count) => {
				const bodyText = document.body?.innerText || '';
				const uploadingText = /上传中|正在上传|处理中/.test(bodyText);
				const progressBars = document.querySelectorAll('[class*="uploading"], [class*="progress-bar"], .upload-progress').length;
				const previewImgs = document.querySelectorAll(
					'.img-preview-area img, .image-list img, [class*="preview"] img, [class*="upload"] img[src^="blob:"], [class*="upload"] img[src*="xhscdn"]',
				).length;
				const publishBtn = document.querySelector('xhs-publish-btn');
				const btnDisabled = publishBtn
					? (publishBtn.getAttribute('submit-disabled') === 'true' && publishBtn.getAttribute('save-disabled') === 'true')
					: false;
				return {
					uploadingText,
					progressBars,
					previewImgs,
					btnDisabled,
					ready: !uploadingText && progressBars === 0 && !btnDisabled && previewImgs >= Math.min(1, count),
				};
			}, expectedCount).catch(() => ({ uploadingText: false, progressBars: 0, previewImgs: 0, ready: false }));

			if (uploadState.ready) {
				// Settle briefly so Xiaohongshu finishes binding uploaded file metadata.
				await page.waitForTimeout(1200);
				return uploadState;
			}
		}

		await page.waitForTimeout(500);
	}

	if (!titleVisible) {
		throw new Error('图片上传后未进入图文编辑表单，可能上传失败或页面结构发生变化');
	}
	return { ready: true, timedOutWaitingSettled: true };
}

async function fillBodyAndTopics(page, editorLocator, desc, tags, trace) {
	await editorLocator.click();
	await page.waitForTimeout(200);

	// Select all and clear existing placeholder text if any.
	await page.keyboard.press('Control+A').catch(() => {});
	await page.keyboard.press('Backspace').catch(() => {});

	const cleanDesc = String(desc || '').trim();
	if (cleanDesc) {
		await page.keyboard.insertText(cleanDesc);
		await page.waitForTimeout(300);
	}

	const cleanTags = [...new Set(
		(Array.isArray(tags) ? tags : [])
			.map((t) => String(t ?? '').replace(/^#+/, '').trim())
			.filter(Boolean),
	)].slice(0, 5);

	if (cleanTags.length > 0) {
		await page.keyboard.press('Enter');
		await page.keyboard.press('Enter');
		let boundTopics = 0;

		for (const tag of cleanTags) {
			await page.keyboard.type(`#${tag}`, { delay: 35 });
			await page.waitForTimeout(700);

			const topicPopup = await findFirstVisibleLocator(
				page,
				[
					'#creator-editor-topic-container .item',
					'.topic-dropdown .topic-item',
					'.ql-mention-list-item',
					'[class*="topic-list"] [class*="item"]',
					'[class*="mention"] [class*="item"]',
				],
				1200,
			);

			if (topicPopup) {
				await topicPopup.locator.click();
				boundTopics += 1;
				await page.waitForTimeout(300);
			} else {
				await page.keyboard.type(' ');
				await page.waitForTimeout(200);
			}
		}

		trace('xhs_browser_topics_filled', `已填充 ${cleanTags.length} 个话题标签（自动匹配话题实体 ${boundTopics} 个）`, {
			totalTags: cleanTags.length,
			boundTopics,
		});
	}
}

async function dismissFeatureGuideIfPresent(page) {
	const guideSelectors = ['button.feature-guide__btn', 'button:has-text("我知道了")'];
	for (const selector of guideSelectors) {
		const btn = page.locator(selector).first();
		if (await btn.isVisible().catch(() => false)) {
			await btn.click().catch(() => {});
			await page.waitForTimeout(300);
			return true;
		}
	}
	return false;
}

async function clickXhsPublishBtnComponent(page, action, trace) {
	const host = page.locator('xhs-publish-btn').first();
	const count = await page.locator('xhs-publish-btn').count().catch(() => 0);
	if (count === 0) return false;

	const deadline = Date.now() + 8000;
	let info = null;
	while (Date.now() < deadline) {
		info = await host.evaluate((el) => {
			const rect = el.getBoundingClientRect();
			return {
				width: rect.width,
				height: rect.height,
				x: rect.x,
				y: rect.y,
				isPublish: el.getAttribute('is-publish') === 'true',
				isSaveDraft: el.getAttribute('is-save-draft') === 'true',
				submitDisabled: el.getAttribute('submit-disabled') === 'true',
				saveDisabled: el.getAttribute('save-disabled') === 'true',
				saveText: el.getAttribute('save-text') || '',
				submitText: el.getAttribute('submit-text') || '',
			};
		}).catch(() => null);

		if (info && info.width > 0 && info.height > 0) {
			if (action === 'draft' && info.isSaveDraft && !info.saveDisabled) break;
			if (action === 'publish' && info.isPublish && !info.submitDisabled) break;
		}
		await page.waitForTimeout(300);
	}

	if (!info || info.width <= 0 || info.height <= 0) return false;
	if (action === 'draft' && (!info.isSaveDraft || info.saveDisabled)) return false;
	if (action === 'publish' && (!info.isPublish || info.submitDisabled)) return false;

	const centerX = info.x + info.width / 2;
	const centerY = info.y + info.height / 2;
	const targetX = action === 'draft'
		? (info.isPublish ? centerX - 72 : centerX)
		: (info.isSaveDraft ? centerX + 72 : centerX);

	trace(
		action === 'draft' ? 'xhs_browser_draft_click' : 'xhs_browser_publish_click',
		action === 'draft'
			? `正在点击「${info.saveText || '暂存离开'}」保存到小红书草稿箱`
			: `正在点击「${info.submitText || '发布'}」提交小红书笔记`,
		{
			via: 'xhs-publish-btn',
			targetX: Math.round(targetX),
			targetY: Math.round(centerY),
			isSaveDraft: info.isSaveDraft,
			isPublish: info.isPublish,
		},
	);
	await page.mouse.click(targetX, centerY);
	return true;
}

export async function publishNoteWithBrowser(payload) {
	return await withPublishLock(async () => {
		const traces = [];
		const trace = (stage, message, metadata = {}, level = 'info') => {
			traces.push({ stage, level, message, metadata });
		};

		const cookies = payload?.cookies;
		if (!cookies || typeof cookies !== 'object' || !cookies.a1 || !cookies.web_session) {
			throw new XhsBrowserError('小红书凭证缺少必要字段（a1 / web_session）', {
				code: 'INVALID_CREDENTIALS',
				status: 400,
				traces,
			});
		}

		const images = Array.isArray(payload?.images) ? payload.images : [];
		if (images.length === 0 || images.length > 18) {
			throw new XhsBrowserError('小红书图文笔记需要 1-18 张图片', {
				code: 'INVALID_IMAGES',
				status: 400,
				traces,
			});
		}

		const title = String(payload?.title || '').trim();
		if (!title) {
			throw new XhsBrowserError('小红书笔记标题不能为空', {
				code: 'INVALID_TITLE',
				status: 400,
				traces,
			});
		}

		const desc = String(payload?.desc || '').trim();
		const tags = Array.isArray(payload?.tags) ? payload.tags : [];
		const draftOnly = payload?.draftOnly !== false;

		const tempDir = await mkdtemp(path.join(os.tmpdir(), 'xhs-pub-'));
		let browser = null;
		let captchaSignal = null;
		let capturedNoteId = '';
		let capturedDraftSuccess = false;

		try {
			const filePaths = [];
			for (let i = 0; i < images.length; i++) {
				const img = images[i];
				const buf = Buffer.from(stripDataUrlPrefix(img.base64), 'base64');
				if (buf.length === 0) {
					throw new XhsBrowserError(`第 ${i + 1} 张图片数据为空`, {
						code: 'INVALID_IMAGES',
						status: 400,
						traces,
					});
				}
				const ext = extensionForMime(img.mimeType);
				const filePath = path.join(tempDir, `card-${String(i + 1).padStart(2, '0')}${ext}`);
				await writeFile(filePath, buf);
				filePaths.push(filePath);
			}

			trace('xhs_browser_launch', `启动独立 Chromium 执行小红书${draftOnly ? '草稿保存' : '公开发布'}（${filePaths.length} 张图）`, {
				draftOnly,
				imageCount: filePaths.length,
			});

			const launched = await launchBrowserContext({
				cookies,
				userAgent: payload.userAgent,
			});
			browser = launched.browser;
			const page = await launched.context.newPage();

			let capturedDraftPath = '';
			page.on('response', async (response) => {
				const url = response.url();
				const status = response.status();
				if (status === 461 || status === 471) {
					captchaSignal = `HTTP ${status} verifytype=${response.headers()['verifytype'] || 'unknown'}`;
					return;
				}
				if (
					url.includes('/web_api/sns/v2/note')
					|| url.includes('/creator/note/')
					|| url.includes('/draft')
					|| url.includes('temp_note')
				) {
					const json = await response.json().catch(() => null);
					if (json && typeof json === 'object') {
						const id = json?.data?.id || json?.data?.note_id || json?.data?.noteId || json?.data?.draft_id || '';
						if (id) capturedNoteId = String(id);
						if (json.success === true || json.code === 0) {
							capturedDraftSuccess = true;
							try {
								capturedDraftPath = new URL(url).pathname;
							} catch {
								capturedDraftPath = 'matched';
							}
						}
					}
				}
			});

			await page.goto(CREATOR_PUBLISH_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
			await page.waitForTimeout(2500);

			if (await detectLoginRequired(page)) {
				throw new XhsBrowserError('小红书登录态已失效，请重新扫码登录或更新 Cookie', {
					code: 'AUTH_EXPIRED',
					status: 401,
					traces,
				});
			}

			const initialCaptcha = captchaSignal || await detectCaptchaOverlay(page);
			if (initialCaptcha) {
				throw new XhsBrowserError(`小红书创作者中心触发安全验证 (${initialCaptcha})，请先在浏览器完成验证后再重试`, {
					code: 'CAPTCHA_REQUIRED',
					status: 429,
					traces,
				});
			}

			await switchToImageTabIfNeeded(page, trace);

			const fileInput = page.locator('input[type="file"]').first();
			const inputCount = await page.locator('input[type="file"]').count();
			if (inputCount === 0) {
				throw new XhsBrowserError('未在小红书创作者发布页找到图片上传控件', {
					code: 'SELECTOR_NOT_FOUND',
					status: 502,
					traces,
				});
			}

			// Prefer image-accepting file input when multiple exist on the page.
			let chosenInput = fileInput;
			for (let idx = 0; idx < inputCount; idx++) {
				const candidate = page.locator('input[type="file"]').nth(idx);
				const accept = ((await candidate.getAttribute('accept')) || '').toLowerCase();
				if (accept.includes('image') || accept.includes('.jpg') || accept.includes('.png')) {
					chosenInput = candidate;
					break;
				}
			}

			trace('xhs_browser_upload_start', `开始向创作者中心上传 ${filePaths.length} 张 3:4 图卡`);
			await chosenInput.setInputFiles(filePaths);
			const uploadState = await waitForImageUploadsComplete(page, filePaths.length);
			trace('xhs_browser_upload_done', `创作者中心图片上传完成`, uploadState);

			await dismissFeatureGuideIfPresent(page);

			const postUploadCaptcha = captchaSignal || await detectCaptchaOverlay(page);
			if (postUploadCaptcha) {
				throw new XhsBrowserError(`上传图片后触发小红书安全验证 (${postUploadCaptcha})，请先在浏览器完成验证后再重试`, {
					code: 'CAPTCHA_REQUIRED',
					status: 429,
					traces,
				});
			}

			// Fill title
			const titleField = await findFirstVisibleLocator(
				page,
				[
					'input[placeholder*="填写标题"]',
					'input[placeholder*="标题"]',
					'.titleInput input',
					'input.d-text',
				],
				10000,
			);
			if (!titleField) {
				throw new XhsBrowserError('未找到小红书标题输入框', {
					code: 'SELECTOR_NOT_FOUND',
					status: 502,
					traces,
				});
			}
			await titleField.locator.click();
			await titleField.locator.fill(title);
			await page.waitForTimeout(300);
			trace('xhs_browser_title_filled', '已填写小红书标题', { titleLength: Array.from(title).length });

			// Fill body + topics
			const editorField = await findFirstVisibleLocator(
				page,
				[
					'.ql-editor',
					'.tiptap.ProseMirror',
					'[contenteditable="true"][role="textbox"]',
					'[contenteditable="true"][data-placeholder*="正文"]',
					'div[contenteditable="true"]',
				],
				10000,
			);
			if (!editorField) {
				throw new XhsBrowserError('未找到小红书正文编辑区域', {
					code: 'SELECTOR_NOT_FOUND',
					status: 502,
					traces,
				});
			}
			await fillBodyAndTopics(page, editorField.locator, desc, tags, trace);

			await page.waitForTimeout(800);
			await dismissFeatureGuideIfPresent(page);

			// Reset draft capture flag right before clicking submit/draft so earlier page-load calls don't false-positive.
			capturedDraftSuccess = false;
			capturedDraftPath = '';

			if (draftOnly) {
				let clickedDraft = await clickXhsPublishBtnComponent(page, 'draft', trace);
				if (!clickedDraft) {
					const draftButton = await findFirstVisibleLocator(
						page,
						[
							'button:has-text("暂存离开")',
							'button:has-text("暂存草稿")',
							'button:has-text("保存草稿")',
							'button:has-text("存草稿")',
							'text="暂存离开"',
						],
						3000,
					);
					if (draftButton) {
						trace('xhs_browser_draft_click', '正在点击草稿暂存按钮保存到小红书草稿箱', {
							selector: draftButton.selector,
						});
						await draftButton.locator.scrollIntoViewIfNeeded().catch(() => {});
						await draftButton.locator.click();
						clickedDraft = true;
					}
				}

				if (clickedDraft) {
					await page.waitForTimeout(1500);

					// Confirm dialog if Xiaohongshu asks to confirm saving draft.
					const confirmBtn = await findFirstVisibleLocator(
						page,
						[
							'.d-modal button:has-text("确定")',
							'.d-modal button:has-text("确认")',
							'.d-modal button:has-text("保存")',
							'[role="dialog"] button:has-text("确定")',
						],
						2000,
					);
					if (confirmBtn) {
						await confirmBtn.locator.click();
					}

					// Wait for toast, draft API response, or redirect out of /publish/publish.
					let confirmedSaved = false;
					let savedSignal = '';
					const waitDeadline = Date.now() + 15000;
					while (Date.now() < waitDeadline) {
						if (captchaSignal || await detectCaptchaOverlay(page)) {
							throw new XhsBrowserError('保存草稿时触发小红书安全验证，请先在浏览器完成验证后再重试', {
								code: 'CAPTCHA_REQUIRED',
								status: 429,
								traces,
							});
						}
						const currentUrl = page.url();
						const savedText = await page.evaluate(() => {
							const text = document.body?.innerText || '';
							return /暂存成功|草稿.*保存|已保存|已存入草稿/.test(text);
						}).catch(() => false);
						if (capturedDraftSuccess) {
							confirmedSaved = true;
							savedSignal = `api:${capturedDraftPath || 'draft'}`;
							break;
						}
						if (savedText) {
							confirmedSaved = true;
							savedSignal = 'toast';
							break;
						}
						if (!currentUrl.includes('/publish/publish')) {
							confirmedSaved = true;
							savedSignal = `redirect:${new URL(currentUrl).pathname}`;
							break;
						}
						await page.waitForTimeout(500);
					}

					if (!confirmedSaved) {
						throw new XhsBrowserError('点击「暂存离开」后未收到草稿保存成功反馈，请稍后重试', {
							code: 'DRAFT_SAVE_UNCONFIRMED',
							status: 502,
							traces,
						});
					}

					const noteId = capturedNoteId || `xhs-draft-${randomUUID().slice(0, 12)}`;
					trace('xhs_browser_draft_done', '已成功保存至小红书创作者中心草稿箱', {
						noteId,
						url: CREATOR_NOTE_MANAGER_URL,
						signal: savedSignal,
					});
					return {
						success: true,
						mode: 'draft',
						noteId,
						url: CREATOR_NOTE_MANAGER_URL,
						message: '已保存至小红书创作者中心草稿箱',
						traces,
					};
				}

				// Fallback in draftOnly mode: ONLY if no draft button exists at all, switch visibility to "仅自己可见".
				await page.evaluate(() => {
					const scroller = document.querySelector('.publish-page');
					if (scroller) scroller.scrollTop = scroller.scrollHeight;
					window.scrollTo(0, document.body.scrollHeight);
				}).catch(() => {});
				await page.waitForTimeout(400);

				let privateOption = await findFirstVisibleLocator(
					page,
					['text="仅自己可见"', 'label:has-text("仅自己可见")', '[role="option"]:has-text("仅自己可见")'],
					2000,
				);
				if (!privateOption) {
					const visibilityTrigger = await findFirstVisibleLocator(
						page,
						[
							'text="公开可见"',
							'[class*="permission"]:has-text("公开")',
							'.d-select:has-text("公开")',
						],
						3000,
					);
					if (visibilityTrigger) {
						await visibilityTrigger.locator.scrollIntoViewIfNeeded().catch(() => {});
						await visibilityTrigger.locator.click();
						await page.waitForTimeout(600);
						privateOption = await findFirstVisibleLocator(
							page,
							['text="仅自己可见"', '[role="option"]:has-text("仅自己可见")', '.d-option:has-text("仅自己可见")', 'li:has-text("仅自己可见")'],
							3000,
						);
					}
				}
				if (!privateOption) {
					throw new XhsBrowserError('未找到「暂存离开」或「仅自己可见」选项，为防止误公开发布已中止', {
						code: 'DRAFT_CONTROL_MISSING',
						status: 502,
						traces,
					});
				}
				await privateOption.locator.click();
				await page.waitForTimeout(500);
				trace('xhs_browser_private_fallback', '未找到「暂存离开」，已切换为「仅自己可见」模式');
			}

			// Reset captured note ID right before clicking publish so earlier page-load API responses do not false-positive.
			capturedNoteId = '';
			capturedDraftSuccess = false;

			// Click publish button (either full publish or private-only fallback above)
			let clickedPublish = await clickXhsPublishBtnComponent(page, 'publish', trace);
			if (!clickedPublish) {
				const publishButton = await findFirstVisibleLocator(
					page,
					[
						'button.publishBtn',
						'button:text-is("发布")',
						'.submit button:has-text("发布")',
					],
					4000,
				);
				if (!publishButton) {
					throw new XhsBrowserError('未找到小红书「发布」按钮', {
						code: 'SELECTOR_NOT_FOUND',
						status: 502,
						traces,
					});
				}
				trace('xhs_browser_publish_click', draftOnly ? '正在以「仅自己可见」提交笔记' : '正在点击「发布」公开提交笔记', {
					selector: publishButton.selector,
					draftOnly,
				});
				await publishButton.locator.click();
				clickedPublish = true;
			}

			let confirmedPublished = false;
			let publishSignal = '';
			const publishDeadline = Date.now() + 30000;
			while (Date.now() < publishDeadline) {
				if (captchaSignal || await detectCaptchaOverlay(page)) {
					throw new XhsBrowserError('发布提交时触发小红书安全验证，请先在浏览器完成验证后再重试', {
						code: 'CAPTCHA_REQUIRED',
						status: 429,
						traces,
					});
				}
				const currentUrl = page.url();
				const publishedText = await page.evaluate(() => {
					const text = document.body?.innerText || '';
					return /发布成功|笔记发布成功/.test(text);
				}).catch(() => false);
				if (capturedNoteId) {
					confirmedPublished = true;
					publishSignal = 'api_note_id';
					break;
				}
				if (publishedText) {
					confirmedPublished = true;
					publishSignal = 'toast';
					break;
				}
				if (currentUrl.includes('published=true') || currentUrl.includes('/publish/success') || currentUrl.includes('/note-manager') || !currentUrl.includes('/publish/publish')) {
					confirmedPublished = true;
					publishSignal = `redirect:${new URL(currentUrl).pathname}`;
					break;
				}
				await page.waitForTimeout(500);
			}

			if (!confirmedPublished) {
				const toastMessage = await page.evaluate(() => {
					const nodes = Array.from(document.querySelectorAll('.d-toast, .d-message, [class*="toast"], [class*="error"]'));
					return nodes
						.map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim())
						.filter((t) => t.length > 0 && t.length <= 80)
						.slice(0, 5)
						.join(' | ');
				}).catch(() => '');
				throw new XhsBrowserError(
					toastMessage
						? `点击「发布」后小红书返回提示：${toastMessage}`
						: '点击「发布」后未收到小红书发布成功反馈，请检查创作者中心状态',
					{
						code: 'PUBLISH_UNCONFIRMED',
						status: 502,
						traces,
					},
				);
			}

			const finalId = capturedNoteId || `xhs-${randomUUID().slice(0, 12)}`;
			const isRealNoteId = /^[a-f0-9]{24}$/i.test(finalId);
			const finalUrl = isRealNoteId
				? `https://www.xiaohongshu.com/explore/${finalId}`
				: CREATOR_NOTE_MANAGER_URL;

			trace('xhs_browser_publish_done', draftOnly ? '已以「仅自己可见」保存小红书笔记' : '小红书图文笔记发布成功', {
				noteId: finalId,
				url: finalUrl,
				signal: publishSignal,
			});

			return {
				success: true,
				mode: draftOnly ? 'draft' : 'published',
				noteId: finalId,
				url: finalUrl,
				message: draftOnly ? '已以「仅自己可见」保存小红书笔记' : '小红书笔记发布成功',
				traces,
			};
		} finally {
			if (browser) {
				await browser.close().catch(() => {});
			}
			await rm(tempDir, { recursive: true, force: true }).catch(() => {});
		}
	});
}
