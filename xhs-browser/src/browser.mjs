import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const DEFAULT_USER_AGENT =
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36';

export function resolveChromiumExecutablePath() {
	const explicit = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim();
	if (explicit && existsSync(explicit)) return explicit;

	if (process.platform !== 'win32') {
		for (const candidate of ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome']) {
			if (existsSync(candidate)) return candidate;
		}
		return undefined;
	}

	// On Windows, inspect local Playwright Chromium cache first, then Chrome/Edge.
	const localAppData = process.env.LOCALAPPDATA;
	if (localAppData) {
		const pwDir = path.join(localAppData, 'ms-playwright');
		if (existsSync(pwDir)) {
			const dirs = readdirSync(pwDir)
				.filter((name) => name.startsWith('chromium-'))
				.sort()
				.reverse();
			for (const dir of dirs) {
				for (const rel of ['chrome-win64/chrome.exe', 'chrome-win/chrome.exe']) {
					const full = path.join(pwDir, dir, rel);
					if (existsSync(full)) return full;
				}
			}
		}
	}

	const winCandidates = [
		path.join(process.env['PROGRAMFILES'] || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
		path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
		path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
		path.join(process.env['PROGRAMFILES'] || 'C:\\Program Files', 'Microsoft\\Edge\\Application\\msedge.exe'),
	];
	for (const candidate of winCandidates) {
		if (existsSync(candidate)) return candidate;
	}

	return undefined;
}

export async function launchBrowserContext({ cookies, userAgent } = {}) {
	const executablePath = resolveChromiumExecutablePath();
	const headless = process.env.XHS_HEADLESS !== 'false';
	const resolvedUa = (typeof userAgent === 'string' && userAgent.trim()) ? userAgent.trim() : DEFAULT_USER_AGENT;

	const browser = await chromium.launch({
		...(executablePath ? { executablePath } : {}),
		headless,
		args: [
			'--disable-blink-features=AutomationControlled',
			'--no-sandbox',
			'--disable-setuid-sandbox',
			'--disable-dev-shm-usage',
			'--disable-gpu',
			'--lang=zh-CN',
		],
	});

	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
		locale: 'zh-CN',
		timezoneId: 'Asia/Shanghai',
		userAgent: resolvedUa,
	});

	await context.addInitScript(() => {
		Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
		Object.defineProperty(navigator, 'languages', { get: () => ['zh-CN', 'zh', 'en'] });
	});

	if (cookies && typeof cookies === 'object') {
		const cookieItems = Object.entries(cookies)
			.map(([name, value]) => [String(name).trim(), String(value ?? '').trim()])
			.filter(([name, value]) => name.length > 0 && value.length > 0)
			.map(([name, value]) => ({
				name,
				value,
				domain: '.xiaohongshu.com',
				path: '/',
				secure: true,
				sameSite: 'Lax',
			}));

		if (cookieItems.length > 0) {
			await context.addCookies(cookieItems);
		}
	}

	return { browser, context, userAgent: resolvedUa };
}

let publishQueueTail = Promise.resolve();

export function withPublishLock(fn) {
	const run = publishQueueTail.then(fn, fn);
	publishQueueTail = run.then(() => undefined, () => undefined);
	return run;
}
