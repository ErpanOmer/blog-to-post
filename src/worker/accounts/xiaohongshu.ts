import { AbstractAccountService } from "@/worker/accounts/abstract";
import { registerAccountService } from "@/worker/accounts/registry";
import type {
	AccountInfo,
	AccountStatus,
	Article,
	ArticleDraft,
	ArticlePublishResult,
	ImageUploadResult,
	VerifyResult,
} from "@/worker/accounts/types";
import type { Article as SharedArticle } from "@/shared/types";
import type { Env } from "@/worker/types";
import {
	XiaohongshuApiError,
	XiaohongshuHttpClient,
	parseXiaohongshuCredential,
	type XiaohongshuHashTag,
} from "@/worker/utils/xiaohongshu-client";
import {
	adaptArticleForXiaohongshu,
	buildFallbackXiaohongshuAdaptation,
	getXiaohongshuCardImageBytes,
	getXiaohongshuPack,
	trimToCodePoints,
} from "@/worker/services/xiaohongshu-pack";
import { shortenXiaohongshuTitle } from "@/shared/xiaohongshu-title";
import { sanitizeImageErrorMessage, sanitizeImageUrl } from "@/worker/utils/media";

const XHS_MAX_TITLE_LEN = 20;
const XHS_MAX_DESC_LEN = 1000;
const XHS_MAX_IMAGES = 18;
const XHS_MAX_TOPICS = 5;

interface PreparedXiaohongshuDraft {
	title: string;
	desc: string;
	fileIds: string[];
	hashTags: XiaohongshuHashTag[];
}

interface PreparedBrowserAssets {
	title: string;
	body: string;
	tags: string[];
	images: ImageUploadCandidate[];
}

interface ImageUploadCandidate {
	sourceLabel: string;
	bytes: Uint8Array;
	mimeType: string;
}

interface BrowserPublishResponse {
	success?: boolean;
	mode?: "draft" | "published";
	noteId?: string;
	url?: string;
	message?: string;
	code?: string;
	traces?: Array<{
		stage?: string;
		level?: "info" | "warn" | "error";
		message?: string;
		metadata?: Record<string, unknown>;
	}>;
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
	let binary = "";
	const chunkSize = 0x8000;
	for (let i = 0; i < bytes.length; i += chunkSize) {
		const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
		binary += String.fromCharCode(...slice);
	}
	return btoa(binary);
}

export default class XiaohongshuAccountService extends AbstractAccountService {
	private draftOnlyMode = true;
	private readonly preparedDrafts = new Map<string, PreparedXiaohongshuDraft>();
	private readonly preparedBrowserDrafts = new Map<string, PreparedBrowserAssets>();
	private readonly customFetch?: typeof fetch;

	constructor(authToken: string, env?: Env, customFetch?: typeof fetch) {
		super("xiaohongshu", authToken, env);
		this.customFetch = customFetch;
	}

	setDraftOnlyMode(draftOnly: boolean): void {
		this.draftOnlyMode = draftOnly;
	}

	protected override platformRequestDelayRange(): { minMs: number; maxMs: number } {
		return { minMs: 1200, maxMs: 2800 };
	}

	protected buildHeaders(): Record<string, string> {
		return {
			accept: "application/json, text/plain, */*",
			"content-type": "application/json;charset=UTF-8",
		};
	}

	private createClient(options: { withDelay?: boolean } = {}): XiaohongshuHttpClient {
		const credential = parseXiaohongshuCredential(this.authToken);
		const customFetch = this.customFetch;
		const fetchFn: typeof fetch = customFetch
			? (input, init) => customFetch(input, init)
			: options.withDelay
				? (input, init) => this.fetchPlatform(typeof input === "string" ? input : String(input), init)
				: (input, init) => fetch(input, init);
		return new XiaohongshuHttpClient(credential, { fetchFn });
	}

	private extractNoteId(result: { id?: string; note_id?: string; noteId?: string } | null | undefined): string {
		return (result?.id || result?.note_id || result?.noteId || "").trim();
	}

	private async uploadBytesWithRetry(
		client: XiaohongshuHttpClient,
		bytes: Uint8Array,
		mimeType: string,
		sourceLabel: string,
	): Promise<string> {
		const normalizedMime = mimeType.toLowerCase() === "image/jpg" ? "image/jpeg" : mimeType.toLowerCase();
		if (normalizedMime === "image/svg+xml") {
			throw new Error("小红书不支持 SVG 图片格式，请使用 JPG/PNG/WebP 或生成 3:4 图卡。");
		}
		if (!["image/jpeg", "image/png", "image/webp"].includes(normalizedMime)) {
			throw new Error(`小红书不支持图片格式 ${normalizedMime}，仅支持 JPG/PNG/WebP。`);
		}

		return await this.withPlatformImageUploadRetry<string>({
			source: sourceLabel,
			upload: async () => {
				const permit = await client.getUploadPermit(1);
				const fileId = permit.fileIds[0];
				await client.uploadImageBytes(fileId, permit.token, bytes, normalizedMime);
				return fileId;
			},
			validateResult: (fileId) => {
				if (!fileId || !fileId.trim()) {
					throw new Error("小红书图片上传未返回有效 file_id");
				}
			},
		});
	}

	private async resolveHashTags(
		client: XiaohongshuHttpClient,
		tags: string[],
	): Promise<{ hashTags: XiaohongshuHashTag[]; suffixText: string }> {
		const cleanedTags = [...new Set(
			tags
				.map((tag) => tag.replace(/^#+/, "").trim())
				.filter(Boolean),
		)].slice(0, XHS_MAX_TOPICS);

		if (cleanedTags.length === 0) {
			return { hashTags: [], suffixText: "" };
		}

		const hashTags: XiaohongshuHashTag[] = [];
		const formattedTokens: string[] = [];

		for (const tag of cleanedTags) {
			try {
				const items = await client.searchTopics(tag);
				const matched = items.find((item) => item?.name?.trim().toLowerCase() === tag.toLowerCase()) ?? items[0];
				if (matched?.id && matched?.name) {
					hashTags.push({
						id: String(matched.id),
						name: matched.name.trim(),
						type: matched.type?.trim() || "topic",
						...(matched.link ? { link: matched.link } : {}),
					});
					formattedTokens.push(`#${matched.name.trim()}[话题]#`);
					continue;
				}
			} catch (error) {
				await this.tracePublish({
					stage: "xhs_topic_search_skipped",
					level: "warn",
					message: `话题「${tag}」查询失败，降级为纯文本标签`,
					metadata: { tag, reason: sanitizeImageErrorMessage(error) },
				});
			}
			formattedTokens.push(`#${tag}`);
		}

		return {
			hashTags,
			suffixText: formattedTokens.join(" "),
		};
	}

	private composeCaption(body: string, topicSuffix: string): string {
		const cleanBody = body.trim();
		const cleanSuffix = topicSuffix.trim();
		if (!cleanSuffix) {
			return trimToCodePoints(cleanBody, XHS_MAX_DESC_LEN);
		}
		const suffixLen = Array.from(cleanSuffix).length;
		const separator = cleanBody ? "\n\n" : "";
		const maxBodyLen = Math.max(0, XHS_MAX_DESC_LEN - suffixLen - separator.length);
		const trimmedBody = trimToCodePoints(cleanBody, maxBodyLen);
		return trimmedBody ? `${trimmedBody}${separator}${cleanSuffix}` : trimToCodePoints(cleanSuffix, XHS_MAX_DESC_LEN);
	}

	private isUsableImageSource(raw?: string | null): raw is string {
		if (!raw) return false;
		const trimmed = raw.trim();
		if (!trimmed) return false;
		if (trimmed.startsWith("data:image/")) return true;
		return /^https?:\/\//i.test(trimmed) || trimmed.startsWith("//");
	}

	private resolveBrowserBaseUrl(): string | null {
		const raw = this.env?.XHS_BROWSER_BASE_URL?.trim();
		if (!raw) return null;
		return raw.replace(/\/+$/, "");
	}

	private async prepareNoteAssets(article: SharedArticle): Promise<PreparedBrowserAssets> {
		let rawTitle = article.title || "";
		let rawBody = article.summary || "";
		let rawTags = Array.isArray(article.tags) ? article.tags : [];
		const candidates: ImageUploadCandidate[] = [];

		const savedPack = this.env ? await getXiaohongshuPack(this.env, article.id) : null;
		if (savedPack && savedPack.cardCount > 0 && this.env) {
			rawTitle = savedPack.title || rawTitle;
			rawBody = savedPack.body || rawBody;
			rawTags = savedPack.tags.length > 0 ? savedPack.tags : rawTags;

			for (let i = 0; i < Math.min(savedPack.cardCount, XHS_MAX_IMAGES); i++) {
				const card = await getXiaohongshuCardImageBytes(this.env, article.id, i);
				if (card) {
					candidates.push({
						sourceLabel: `md2card-slide-${i + 1}`,
						bytes: card.bytes,
						mimeType: card.mimeType,
					});
				}
			}

			await this.tracePublish({
				stage: "xhs_card_pack_loaded",
				message: `已加载小红书 3:4 图卡素材（共 ${candidates.length} 张）`,
				metadata: {
					sourceMode: savedPack.sourceMode,
					themeId: savedPack.themeId,
					cardCount: candidates.length,
				},
			});
		}

		if (candidates.length === 0) {
			const adapted = this.env
				? await adaptArticleForXiaohongshu(this.env, {
					title: article.title,
					content: article.content,
					summary: article.summary,
					tags: article.tags,
				})
				: buildFallbackXiaohongshuAdaptation({
					title: article.title,
					content: article.content,
					summary: article.summary,
					tags: article.tags,
				});

			rawTitle = savedPack?.title || adapted.title;
			rawBody = savedPack?.body || adapted.body;
			rawTags = savedPack?.tags?.length ? savedPack.tags : adapted.tags;

			await this.tracePublish({
				stage: "xhs_content_adapted",
				message: adapted.usedAI
					? "未找到预渲染图卡，已使用现有 AI 生成小红书标题与正文并提取文章配图"
					: "未找到预渲染图卡，已使用默认规则提取小红书文案与文章配图",
				metadata: {
					usedAI: adapted.usedAI,
					fallbackReason: adapted.fallbackReason ?? null,
				},
			});

			const imageUrls = new Set<string>();
			if (this.isUsableImageSource(article.coverImage)) {
				imageUrls.add(article.coverImage.trim());
			}
			for (const url of this.collectImageUrlsFromMarkdownAndHtml(article.content, article.htmlContent || "")) {
				if (this.isUsableImageSource(url)) {
					imageUrls.add(url.trim());
				}
				if (imageUrls.size >= XHS_MAX_IMAGES) break;
			}

			for (const url of imageUrls) {
				try {
					const resolved = await this.resolveSourceImage(url);
					if (resolved.mimeType === "image/svg+xml") {
						await this.tracePublish({
							stage: "xhs_image_skipped_svg",
							level: "warn",
							message: `跳过 SVG 图片（小红书不支持）：${sanitizeImageUrl(url)}`,
							metadata: { source: sanitizeImageUrl(url) },
						});
						continue;
					}
					const bytes = new Uint8Array(await resolved.blob.arrayBuffer());
					candidates.push({
						sourceLabel: sanitizeImageUrl(url),
						bytes,
						mimeType: resolved.mimeType,
					});
				} catch (error) {
					await this.tracePublish({
						stage: "xhs_image_download_skipped",
						level: "warn",
						message: `文章配图下载失败，尝试跳过：${sanitizeImageErrorMessage(error)}`,
						metadata: { source: sanitizeImageUrl(url) },
					});
				}
			}
		}

		if (candidates.length === 0) {
			throw new Error(
				"小红书图文笔记至少需要 1 张图片。请在发布弹窗的小红书条目右上角打开「3:4 图文卡片」生成图卡，或为文章添加封面/正文配图。",
			);
		}

		const title = shortenXiaohongshuTitle(rawTitle || article.title || "技术分享", XHS_MAX_TITLE_LEN);
		const body = trimToCodePoints((rawBody || article.summary || article.title || "").trim(), XHS_MAX_DESC_LEN);
		const tags = [...new Set(
			rawTags.map((tag) => String(tag ?? "").replace(/^#+/, "").trim()).filter(Boolean),
		)].slice(0, XHS_MAX_TOPICS);

		return { title, body, tags, images: candidates };
	}

	private async submitViaBrowserSidecar(
		browserBaseUrl: string,
		assets: PreparedBrowserAssets,
		draftOnly: boolean,
	): Promise<{ noteId: string; url: string; message: string }> {
		const credential = parseXiaohongshuCredential(this.authToken);
		const headers: Record<string, string> = {
			"content-type": "application/json;charset=UTF-8",
			accept: "application/json",
		};
		const apiKey = this.env?.XHS_BROWSER_API_KEY?.trim();
		if (apiKey) {
			headers["x-xhs-browser-token"] = apiKey;
		}

		await this.tracePublish({
			stage: "xhs_browser_request",
			message: `通过独立浏览器侧车执行小红书${draftOnly ? "草稿箱暂存" : "正式发布"}（${assets.images.length} 张图）`,
			metadata: {
				draftOnly,
				imageCount: assets.images.length,
				titleLength: Array.from(assets.title).length,
				bodyLength: Array.from(assets.body).length,
				tagCount: assets.tags.length,
			},
		});

		const doFetch: typeof fetch = this.customFetch
			? (input, init) => this.customFetch!(input, init)
			: (input, init) => fetch(input, init);

		const res = await doFetch(`${browserBaseUrl}/publish`, {
			method: "POST",
			headers,
			body: JSON.stringify({
				cookies: credential.cookies,
				userAgent: credential.userAgent,
				title: assets.title,
				desc: assets.body,
				tags: assets.tags,
				images: assets.images.map((item, idx) => ({
					base64: uint8ArrayToBase64(item.bytes),
					mimeType: item.mimeType,
					filename: `card-${idx + 1}.jpg`,
				})),
				draftOnly,
			}),
		});

		const payload = await res.json().catch(() => null) as BrowserPublishResponse | null;
		if (Array.isArray(payload?.traces)) {
			for (const entry of payload.traces) {
				await this.tracePublish({
					stage: entry.stage || "xhs_browser_step",
					level: entry.level || "info",
					message: entry.message || "浏览器侧车执行步骤",
					metadata: entry.metadata,
				});
			}
		}

		if (!res.ok || !payload?.success) {
			const msg = payload?.message || `小红书浏览器侧车返回错误 (HTTP ${res.status})`;
			if (payload?.code === "CAPTCHA_REQUIRED") {
				throw new XiaohongshuApiError(msg, { status: 429, isRiskControl: true });
			}
			if (payload?.code === "AUTH_EXPIRED") {
				throw new XiaohongshuApiError(msg, { status: 401, isAuthExpired: true });
			}
			throw new Error(msg);
		}

		const noteId = (payload.noteId || "").trim() || `xhs-draft-${crypto.randomUUID().slice(0, 12)}`;
		const url = (payload.url || "").trim() || "https://creator.xiaohongshu.com/new/note-manager";
		return {
			noteId,
			url,
			message: payload.message || (draftOnly ? "已保存至小红书创作者中心草稿箱" : "小红书笔记发布成功"),
		};
	}

	private async prepareNoteResources(
		client: XiaohongshuHttpClient,
		article: SharedArticle,
	): Promise<PreparedXiaohongshuDraft> {
		const assets = await this.prepareNoteAssets(article);

		const fileIds: string[] = [];
		for (let i = 0; i < assets.images.length; i++) {
			const candidate = assets.images[i];
			await this.tracePublish({
				stage: "xhs_image_upload_start",
				message: `上传第 ${i + 1}/${assets.images.length} 张小红书配图`,
				metadata: {
					index: i + 1,
					total: assets.images.length,
					source: candidate.sourceLabel,
					mimeType: candidate.mimeType,
					bytes: candidate.bytes.length,
				},
			});
			const fileId = await this.uploadBytesWithRetry(
				client,
				candidate.bytes,
				candidate.mimeType,
				candidate.sourceLabel,
			);
			fileIds.push(fileId);
			await this.tracePublish({
				stage: "xhs_image_upload_done",
				message: `第 ${i + 1}/${assets.images.length} 张配图上传完成`,
				metadata: { index: i + 1, fileId },
			});
		}

		const { hashTags, suffixText } = await this.resolveHashTags(client, assets.tags);
		const desc = this.composeCaption(assets.body, suffixText);

		return { title: assets.title, desc, fileIds, hashTags };
	}

	async verify(): Promise<VerifyResult> {
		try {
			const accountInfo = await this.info();
			if (!accountInfo.isLogin) {
				return {
					valid: false,
					message: "小红书登录态已失效，请重新扫码登录或更新 Cookie",
				};
			}
			return {
				valid: true,
				message: "小红书账号验证成功",
				accountInfo,
			};
		} catch (error) {
			return {
				valid: false,
				message: error instanceof Error ? error.message : "小红书账号验证失败",
			};
		}
	}

	async status(): Promise<AccountStatus> {
		const result = await this.verify();
		return {
			isActive: result.valid,
			isVerified: result.valid,
			lastVerifiedAt: Date.now(),
			message: result.message,
		};
	}

	async info(): Promise<AccountInfo> {
		const client = this.createClient({ withDelay: false });
		let primaryError: unknown = null;
		try {
			const me = await client.getSelfInfo();
			if (me && me.guest !== true && me.user_id) {
				return {
					id: me.user_id,
					name: me.nickname?.trim() || me.red_id?.trim() || me.user_id,
					avatar: me.images || me.imageb || undefined,
					isLogin: true,
				};
			}
			primaryError = new Error("小红书登录态已失效（游客状态），请重新扫码登录或更新 Cookie");
		} catch (error) {
			if (error instanceof XiaohongshuApiError && error.isAuthExpired) {
				throw error;
			}
			primaryError = error;
		}

		// Fallback to creator center user info endpoint (supports creator.xiaohongshu.com cookies).
		try {
			const creatorInfo = await client.getCreatorUserInfo();
			if (creatorInfo?.userId) {
				return {
					id: creatorInfo.userId,
					name: creatorInfo.userName?.trim() || creatorInfo.redId?.trim() || creatorInfo.userId,
					avatar: creatorInfo.userAvatar || undefined,
					isLogin: true,
				};
			}
		} catch {
			// Fall through to primary error so callers see the root cause.
		}

		throw primaryError instanceof Error
			? primaryError
			: new Error("小红书登录态已失效，请重新扫码登录或更新 Cookie");
	}

	async imageUpload(imageData: string): Promise<ImageUploadResult> {
		try {
			const resolved = await this.resolveSourceImage(imageData);
			const bytes = new Uint8Array(await resolved.blob.arrayBuffer());
			const client = this.createClient({ withDelay: false });
			const fileId = await this.uploadBytesWithRetry(
				client,
				bytes,
				resolved.mimeType,
				sanitizeImageUrl(imageData),
			);
			return {
				success: true,
				url: `https://sns-webpic-qc.xhscdn.com/${fileId}`,
				message: fileId,
			};
		} catch (error) {
			return {
				success: false,
				message: sanitizeImageErrorMessage(error),
			};
		}
	}

	async articleDraft(article: SharedArticle): Promise<ArticleDraft | null> {
		const browserBaseUrl = this.resolveBrowserBaseUrl();
		if (browserBaseUrl) {
			const assets = await this.prepareNoteAssets(article);
			if (this.draftOnlyMode) {
				const result = await this.submitViaBrowserSidecar(browserBaseUrl, assets, true);
				return {
					id: result.noteId,
					title: assets.title,
					content: assets.body,
					createdAt: Date.now(),
					url: result.url,
				};
			}

			const preparedId = `xhs-browser-prepared-${crypto.randomUUID()}`;
			this.preparedBrowserDrafts.set(preparedId, assets);
			await this.tracePublish({
				stage: "xhs_browser_publish_prepared",
				message: `已准备 ${assets.images.length} 张小红书图卡，等待浏览器侧车正式发布`,
				metadata: { preparedId, imageCount: assets.images.length },
			});
			return {
				id: preparedId,
				title: assets.title,
				content: assets.body,
				createdAt: Date.now(),
				url: "https://creator.xiaohongshu.com/publish/publish",
			};
		}

		const client = this.createClient({ withDelay: true });
		const prepared = await this.prepareNoteResources(client, article);

		if (this.draftOnlyMode) {
			await this.tracePublish({
				stage: "xhs_private_draft_submit",
				message: "以「仅自己可见」模式提交小红书草稿笔记",
				metadata: {
					titleLength: Array.from(prepared.title).length,
					descLength: Array.from(prepared.desc).length,
					imageCount: prepared.fileIds.length,
					topicCount: prepared.hashTags.length,
				},
			});

			const created = await client.createImageNote({
				...prepared,
				isPrivate: true,
			});
			const noteId = this.extractNoteId(created);
			if (!noteId) {
				throw new Error("小红书创建仅自己可见笔记失败：接口未返回 note_id");
			}

			const url = `https://www.xiaohongshu.com/explore/${noteId}`;
			await this.tracePublish({
				stage: "xhs_private_draft_done",
				message: "小红书「仅自己可见」笔记已创建，可在 App / 创作者中心确认后公开",
				metadata: { noteId, url, isPrivate: true },
			});

			return {
				id: noteId,
				title: prepared.title,
				content: prepared.desc,
				createdAt: Date.now(),
				url,
			};
		}

		// Full-publish mode: cache prepared images & payload so articlePublish submits once without duplicates.
		const preparedId = `xhs-prepared-${crypto.randomUUID()}`;
		this.preparedDrafts.set(preparedId, prepared);

		await this.tracePublish({
			stage: "xhs_publish_prepared",
			message: `已完成小红书配图上传（${prepared.fileIds.length} 张），准备正式公开发布`,
			metadata: {
				preparedId,
				titleLength: Array.from(prepared.title).length,
				descLength: Array.from(prepared.desc).length,
				imageCount: prepared.fileIds.length,
			},
		});

		return {
			id: preparedId,
			title: prepared.title,
			content: prepared.desc,
			createdAt: Date.now(),
			url: "https://creator.xiaohongshu.com/publish/publish",
		};
	}

	async articlePublish(article: SharedArticle): Promise<ArticlePublishResult> {
		try {
			const browserBaseUrl = this.resolveBrowserBaseUrl();
			if (browserBaseUrl) {
				const draftKey = article.draftId?.trim() ?? "";
				let assets = draftKey ? this.preparedBrowserDrafts.get(draftKey) : undefined;
				if (draftKey) {
					this.preparedBrowserDrafts.delete(draftKey);
				}
				if (!assets) {
					assets = await this.prepareNoteAssets(article);
				}
				const result = await this.submitViaBrowserSidecar(browserBaseUrl, assets, false);
				return {
					success: true,
					articleId: result.noteId,
					url: result.url,
					message: result.message,
				};
			}

			const client = this.createClient({ withDelay: true });
			const draftKey = article.draftId?.trim() ?? "";
			let prepared = draftKey ? this.preparedDrafts.get(draftKey) : undefined;
			if (draftKey) {
				this.preparedDrafts.delete(draftKey);
			}
			if (!prepared) {
				prepared = await this.prepareNoteResources(client, article);
			}

			await this.tracePublish({
				stage: "xhs_publish_submit",
				message: "正在公开发布小红书图文笔记",
				metadata: {
					titleLength: Array.from(prepared.title).length,
					descLength: Array.from(prepared.desc).length,
					imageCount: prepared.fileIds.length,
					topicCount: prepared.hashTags.length,
				},
			});

			const created = await client.createImageNote({
				...prepared,
				isPrivate: false,
			});
			const noteId = this.extractNoteId(created);
			if (!noteId) {
				return {
					success: false,
					message: "小红书公开发布未返回有效 note_id",
				};
			}

			const url = `https://www.xiaohongshu.com/explore/${noteId}`;
			await this.tracePublish({
				stage: "xhs_publish_done",
				message: "小红书图文笔记发布成功",
				metadata: { noteId, url, isPrivate: false },
			});

			return {
				success: true,
				articleId: noteId,
				url,
				message: "小红书笔记发布成功",
			};
		} catch (error) {
			return {
				success: false,
				message: error instanceof Error ? error.message : "小红书笔记发布失败",
			};
		}
	}

	async articleDelete(articleId: string): Promise<{ success: boolean; message: string }> {
		try {
			const client = this.createClient({ withDelay: false });
			await client.deleteNote(articleId);
			return { success: true, message: "小红书笔记已删除" };
		} catch (error) {
			return {
				success: false,
				message: error instanceof Error ? error.message : "删除小红书笔记失败",
			};
		}
	}

	async articleList(page = 1): Promise<Article[]> {
		try {
			const client = this.createClient({ withDelay: false });
			const notes = await client.getCreatorNotes(Math.max(0, page - 1));
			return notes.map((note) => ({
				id: String(note.id || note.note_id || ""),
				title: note.display_title || note.title || "",
				content: note.desc || "",
				status: "published" as const,
			}));
		} catch {
			return [];
		}
	}

	async articleDetail(): Promise<Article | null> {
		return null;
	}

	async articleTags(): Promise<string[]> {
		return [];
	}
}

registerAccountService("xiaohongshu", XiaohongshuAccountService);
