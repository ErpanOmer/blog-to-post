import { randomUUID } from 'node:crypto';
import { launchBrowserContext } from './browser.mjs';

const QR_TTL_MS = 4 * 60 * 1000;
const CREATOR_LOGIN_URL = 'https://creator.xiaohongshu.com/login';

let activeSession = null;

async function closeActiveSession() {
	if (!activeSession) return;
	const current = activeSession;
	activeSession = null;
	if (current.timer) clearTimeout(current.timer);
	await current.browser.close().catch(() => {});
}

export async function closeAllQrSessions() {
	await closeActiveSession();
}

export async function createQrSession() {
	await closeActiveSession();

	const { browser, context, userAgent } = await launchBrowserContext();
	const page = await context.newPage();

	let interceptedQr = null;
	page.on('response', async (response) => {
		const url = response.url();
		if (url.includes('/qrcode/create') || url.includes('/login/qrcode')) {
			const json = await response.json().catch(() => null);
			const data = json?.data;
			if (data?.url && data?.qr_id) {
				interceptedQr = {
					qrId: String(data.qr_id),
					url: String(data.url),
				};
			}
		}
	});

	try {
		await page.goto(CREATOR_LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 35000 });
		await page.waitForTimeout(2000);

		// Creator login page often defaults to SMS login; click the top-right QR toggle icon if present.
		const toggleSelectors = [
			'img.css-wemwzq',
			'.login-box-container img[src*="qrcode"]',
			'[class*="qrcode-switch"]',
			'[class*="login-switch"]',
			'text="扫码登录"',
		];
		for (const selector of toggleSelectors) {
			const el = page.locator(selector).first();
			if (await el.isVisible().catch(() => false)) {
				await el.click().catch(() => {});
				await page.waitForTimeout(1500);
				break;
			}
		}

		// Wait briefly for either intercepted QR URL or rendered QR <img>/<canvas>.
		let qrImageDataUrl = '';
		const deadline = Date.now() + 12000;
		while (Date.now() < deadline && !qrImageDataUrl) {
			const qrElSelectors = [
				'img.qrcode-img',
				'.qrcode-img img',
				'img[src^="data:image"]',
				'canvas.qrcode',
				'.login-container canvas',
				'.login-box-container canvas',
			];
			for (const selector of qrElSelectors) {
				const el = page.locator(selector).first();
				if (await el.isVisible().catch(() => false)) {
					const box = await el.boundingBox().catch(() => null);
					if (box && box.width >= 100 && box.height >= 100) {
						const buf = await el.screenshot({ type: 'png' }).catch(() => null);
						if (buf && buf.length > 100) {
							qrImageDataUrl = `data:image/png;base64,${buf.toString('base64')}`;
							break;
						}
					}
				}
			}
			if (interceptedQr?.url && qrImageDataUrl) break;
			if (interceptedQr?.url && Date.now() > deadline - 4000) break;
			await page.waitForTimeout(400);
		}

		if (!qrImageDataUrl && !interceptedQr?.url) {
			throw new Error('未能从小红书创作者登录页获取二维码，请稍后重试或改用手动 Cookie');
		}

		const sessionId = randomUUID();
		const createdAt = Date.now();
		const expiresAt = createdAt + QR_TTL_MS;
		const timer = setTimeout(() => {
			if (activeSession?.sessionId === sessionId) {
				void closeActiveSession();
			}
		}, QR_TTL_MS);

		activeSession = {
			sessionId,
			browser,
			context,
			page,
			userAgent,
			createdAt,
			expiresAt,
			timer,
		};

		return {
			sessionId,
			qrId: interceptedQr?.qrId || sessionId,
			url: interceptedQr?.url || '',
			qrImageDataUrl: qrImageDataUrl || undefined,
			expiresAt,
		};
	} catch (error) {
		await browser.close().catch(() => {});
		throw error;
	}
}

export async function pollQrSession(sessionId) {
	if (!activeSession || activeSession.sessionId !== sessionId) {
		return { status: 'expired', message: '二维码已过期，请刷新重新生成' };
	}

	if (Date.now() > activeSession.expiresAt) {
		await closeActiveSession();
		return { status: 'expired', message: '二维码已过期，请刷新重新生成' };
	}

	const { page, context, userAgent } = activeSession;
	const currentUrl = page.url();
	const leftLoginPage = currentUrl.includes('xiaohongshu.com') && !/\/login\b/i.test(currentUrl);

	const allCookies = await context.cookies(['https://www.xiaohongshu.com', 'https://creator.xiaohongshu.com']).catch(() => []);
	const cookieMap = {};
	for (const cookie of allCookies) {
		if (cookie.name && cookie.value) {
			cookieMap[cookie.name] = cookie.value;
		}
	}

	const hasLoggedInCookies = Boolean(
		cookieMap.a1
		&& cookieMap.web_session
		&& (leftLoginPage || cookieMap['access-token-creator.xiaohongshu.com'] || cookieMap['customer-sso-sid']),
	);

	if (hasLoggedInCookies) {
		await closeActiveSession();
		return {
			status: 'confirmed',
			message: '扫码登录成功',
			cookies: cookieMap,
			userAgent,
		};
	}

	const pageStatus = await page.evaluate(() => {
		const text = document.body?.innerText || '';
		if (/二维码已过期|已失效|点击刷新/.test(text)) return 'expired';
		if (/已扫码|请在手机上确认|扫描成功/.test(text)) return 'scanned';
		return 'waiting';
	}).catch(() => 'waiting');

	if (pageStatus === 'expired') {
		await closeActiveSession();
		return { status: 'expired', message: '二维码已过期，请刷新重试' };
	}
	if (pageStatus === 'scanned') {
		return { status: 'scanned', message: '已扫码，请在小红书 App 上确认登录' };
	}
	return { status: 'waiting', message: '请打开小红书 App 扫一扫' };
}

export async function cancelQrSession(sessionId) {
	if (activeSession && (!sessionId || activeSession.sessionId === sessionId)) {
		await closeActiveSession();
		return true;
	}
	return false;
}
