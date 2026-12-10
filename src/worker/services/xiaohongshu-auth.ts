import {
	CryptoConfig,
	SessionManager,
	Xhshow,
	createWebSskExchange,
	extractEncryptedSsk,
	type WebSskExchange,
} from "@ikenxuan/xhshow-ts";
import type { Env } from "@/worker/types";
import {
	deleteStoredEntry,
	getStoredText,
	isUnifiedStorage,
	putStoredText,
} from "@/worker/db/app-storage";
import {
	XHS_EDITH_HOST,
	XHS_HOME_URL,
	XiaohongshuApiError,
	XiaohongshuCaptchaError,
	XiaohongshuHttpClient,
	cookiesToHeader,
	mergeSetCookieHeaders,
	serializeXiaohongshuCredential,
	type XiaohongshuCredential,
} from "@/worker/utils/xiaohongshu-client";

const QR_SESSION_TTL_MS = 5 * 60 * 1000;
const QR_SESSION_STORAGE_PREFIX = "xhs:qr:";

interface PersistedQrSession {
	qrId: string;
	code: string;
	url: string;
	cookies: Record<string, string>;
	userAgent: string;
	createdAt: number;
}

interface ActiveQrSession extends PersistedQrSession {
	config: CryptoConfig;
	xhshow: Xhshow;
	sessionManager: SessionManager;
	sskExchange?: WebSskExchange;
}

export interface XiaohongshuQrCreateResult {
	sessionId: string;
	qrId: string;
	url: string;
	qrImageDataUrl?: string;
	expiresAt: number;
}

export interface XiaohongshuQrPollResult {
	status: "waiting" | "scanned" | "confirmed" | "expired";
	message: string;
	authToken?: string;
	accountInfo?: {
		id: string;
		name: string;
		avatar?: string;
	};
}

const activeQrSessions = new Map<string, ActiveQrSession>();

function pruneExpiredMemorySessions(now = Date.now()): void {
	for (const [id, session] of activeQrSessions.entries()) {
		if (now - session.createdAt > QR_SESSION_TTL_MS) {
			activeQrSessions.delete(id);
		}
	}
}

async function persistQrSessionFallback(env: Env, sessionId: string, data: PersistedQrSession): Promise<void> {
	const key = `${QR_SESSION_STORAGE_PREFIX}${sessionId}`;
	const serialized = JSON.stringify(data);
	const expirationSec = Math.floor((data.createdAt + QR_SESSION_TTL_MS) / 1000);
	try {
		if (await isUnifiedStorage(env.DB)) {
			await putStoredText(env.DB, "kv", key, serialized, { expiration: expirationSec });
		} else if (env.PROMPTS) {
			await env.PROMPTS.put(key, serialized, { expirationTtl: Math.ceil(QR_SESSION_TTL_MS / 1000) });
		}
	} catch {
		// In-memory map remains primary; storage fallback is best-effort.
	}
}

async function loadQrSessionFallback(env: Env, sessionId: string): Promise<ActiveQrSession | null> {
	const key = `${QR_SESSION_STORAGE_PREFIX}${sessionId}`;
	let raw: string | null = null;
	try {
		if (await isUnifiedStorage(env.DB)) {
			raw = await getStoredText(env.DB, "kv", key);
		} else if (env.PROMPTS) {
			raw = await env.PROMPTS.get(key);
		}
	} catch {
		raw = null;
	}
	if (!raw) return null;

	try {
		const persisted = JSON.parse(raw) as PersistedQrSession;
		if (!persisted.qrId || !persisted.code || Date.now() - persisted.createdAt > QR_SESSION_TTL_MS) {
			return null;
		}
		const config = persisted.userAgent
			? new CryptoConfig().forUserAgent(persisted.userAgent)
			: new CryptoConfig();
		return {
			...persisted,
			config,
			xhshow: new Xhshow(config),
			sessionManager: new SessionManager(config),
		};
	} catch {
		return null;
	}
}

async function clearQrSession(env: Env, sessionId: string): Promise<void> {
	activeQrSessions.delete(sessionId);
	const key = `${QR_SESSION_STORAGE_PREFIX}${sessionId}`;
	try {
		if (await isUnifiedStorage(env.DB)) {
			await deleteStoredEntry(env.DB, "kv", key);
		} else if (env.PROMPTS) {
			await env.PROMPTS.delete(key);
		}
	} catch {
		// ignore cleanup errors
	}
}

function buildQrBaseHeaders(config: CryptoConfig, cookies: Record<string, string>): Record<string, string> {
	return {
		"user-agent": config.PUBLIC_USERAGENT,
		"content-type": "application/json;charset=UTF-8",
		accept: "application/json, text/plain, */*",
		origin: XHS_HOME_URL,
		referer: `${XHS_HOME_URL}/`,
		cookie: cookiesToHeader(cookies),
	};
}

function resolveXhsBrowserBaseUrl(env?: Env): string | null {
	const raw = env?.XHS_BROWSER_BASE_URL?.trim();
	if (!raw) return null;
	return raw.replace(/\/+$/, "");
}

function buildXhsBrowserHeaders(env?: Env): Record<string, string> {
	const headers: Record<string, string> = {
		"content-type": "application/json;charset=UTF-8",
		accept: "application/json",
	};
	const token = env?.XHS_BROWSER_API_KEY?.trim();
	if (token) {
		headers["x-xhs-browser-token"] = token;
	}
	return headers;
}

export async function createXiaohongshuQrSession(
	env: Env,
	fetchFn: typeof fetch = fetch,
): Promise<XiaohongshuQrCreateResult> {
	const doFetch: typeof fetch = (input, init) => fetchFn(input, init);
	const browserBaseUrl = resolveXhsBrowserBaseUrl(env);
	if (browserBaseUrl) {
		const res = await doFetch(`${browserBaseUrl}/qrcode/create`, {
			method: "POST",
			headers: buildXhsBrowserHeaders(env),
			body: "{}",
		});
		const json = await res.json().catch(() => null) as {
			sessionId?: string;
			qrId?: string;
			url?: string;
			qrImageDataUrl?: string;
			expiresAt?: number;
			message?: string;
		} | null;
		if (!res.ok || !json?.sessionId || (!json.qrImageDataUrl && !json.url)) {
			throw new XiaohongshuApiError(
				json?.message || `通过浏览器侧车生成小红书二维码失败 (HTTP ${res.status})`,
				{ status: res.status },
			);
		}
		return {
			sessionId: json.sessionId,
			qrId: json.qrId || json.sessionId,
			url: json.url || "",
			...(json.qrImageDataUrl ? { qrImageDataUrl: json.qrImageDataUrl } : {}),
			expiresAt: Number.isFinite(json.expiresAt) ? Number(json.expiresAt) : Date.now() + QR_SESSION_TTL_MS,
		};
	}

	pruneExpiredMemorySessions();

	const config = new CryptoConfig();
	const xhshow = new Xhshow(config);
	const sessionManager = new SessionManager(config);
	const a1 = Xhshow.generateA1();
	const webId = Xhshow.generateWebId(a1);
	const cookies: Record<string, string> = { a1, webId };
	let sskExchange: WebSskExchange | undefined;
	try {
		sskExchange = createWebSskExchange(config.SSK_SERVER_PUBLIC_KEY);
	} catch {
		// SSK exchange is optional; polling works even without x6/x7.
		sskExchange = undefined;
	}

	// Step 1: Activate guest session so edith issues initial web_session / acw_tc cookies.
	const activateUri = "/api/sns/web/v1/login/activate";
	const activateHeaders = xhshow.signHeadersPost(
		activateUri,
		cookies,
		"xhs-pc-web",
		{},
		undefined,
		sessionManager,
	);
	const activateRes = await doFetch(`${XHS_EDITH_HOST}${activateUri}`, {
		method: "POST",
		headers: {
			...buildQrBaseHeaders(config, cookies),
			...activateHeaders,
		},
		body: "{}",
	});
	mergeSetCookieHeaders(cookies, activateRes.headers);
	if (activateRes.status === 461 || activateRes.status === 471) {
		throw new XiaohongshuCaptchaError(
			activateRes.headers.get("verifytype") ?? "unknown",
			activateRes.headers.get("verifyuuid") ?? "unknown",
		);
	}
	const activateText = await activateRes.text();
	try {
		const activateJson = JSON.parse(activateText) as { data?: { session?: string } };
		if (activateJson?.data?.session && !cookies.web_session) {
			cookies.web_session = activateJson.data.session;
		}
	} catch {
		// Ignore non-JSON body if cookies were already set.
	}

	// Step 2: Create QR code session.
	const qrUri = "/api/sns/web/v1/login/qrcode/create";
	const qrBody = { qr_type: 1 };
	const qrHeaders = xhshow.signHeadersPost(
		qrUri,
		cookies,
		"xhs-pc-web",
		qrBody,
		undefined,
		sessionManager,
	);
	const qrRes = await doFetch(`${XHS_EDITH_HOST}${qrUri}`, {
		method: "POST",
		headers: {
			...buildQrBaseHeaders(config, cookies),
			...qrHeaders,
		},
		body: JSON.stringify(qrBody),
	});
	mergeSetCookieHeaders(cookies, qrRes.headers);
	if (qrRes.status === 461 || qrRes.status === 471) {
		throw new XiaohongshuCaptchaError(
			qrRes.headers.get("verifytype") ?? "unknown",
			qrRes.headers.get("verifyuuid") ?? "unknown",
		);
	}
	const qrJson = await qrRes.json().catch(() => null) as {
		success?: boolean;
		code?: number;
		msg?: string;
		data?: { qr_id?: string; code?: string; url?: string };
	} | null;

	const qrId = qrJson?.data?.qr_id?.trim() ?? "";
	const code = qrJson?.data?.code?.trim() ?? "";
	const url = qrJson?.data?.url?.trim() ?? "";
	if (!qrRes.ok || !qrJson?.success || !qrId || !code || !url) {
		throw new XiaohongshuApiError(
			`生成小红书登录二维码失败 (HTTP ${qrRes.status}${qrJson?.code !== undefined ? `, code=${qrJson.code}` : ""}${qrJson?.msg ? `: ${qrJson.msg}` : ""})`,
			{ code: qrJson?.code, status: qrRes.status },
		);
	}

	const createdAt = Date.now();
	const sessionId = crypto.randomUUID();
	const activeSession: ActiveQrSession = {
		qrId,
		code,
		url,
		cookies,
		userAgent: config.PUBLIC_USERAGENT,
		createdAt,
		config,
		xhshow,
		sessionManager,
		sskExchange,
	};
	activeQrSessions.set(sessionId, activeSession);
	await persistQrSessionFallback(env, sessionId, {
		qrId,
		code,
		url,
		cookies,
		userAgent: config.PUBLIC_USERAGENT,
		createdAt,
	});

	return {
		sessionId,
		qrId,
		url,
		expiresAt: createdAt + QR_SESSION_TTL_MS,
	};
}

export async function pollXiaohongshuQrSession(
	env: Env,
	sessionId: string,
	fetchFn: typeof fetch = fetch,
): Promise<XiaohongshuQrPollResult> {
	const doFetch: typeof fetch = (input, init) => fetchFn(input, init);
	const browserBaseUrl = resolveXhsBrowserBaseUrl(env);
	if (browserBaseUrl) {
		const res = await doFetch(
			`${browserBaseUrl}/qrcode/${encodeURIComponent(sessionId)}/status`,
			{
				method: "GET",
				headers: buildXhsBrowserHeaders(env),
			},
		);
		const json = await res.json().catch(() => null) as {
			status?: "waiting" | "scanned" | "confirmed" | "expired";
			message?: string;
			cookies?: Record<string, string>;
			userAgent?: string;
		} | null;

		if (!res.ok || !json?.status) {
			throw new XiaohongshuApiError(
				json?.message || `查询小红书浏览器扫码状态失败 (HTTP ${res.status})`,
				{ status: res.status },
			);
		}

		if (json.status !== "confirmed") {
			return {
				status: json.status,
				message: json.message || (json.status === "expired" ? "二维码已过期，请刷新重试" : "等待扫码确认..."),
			};
		}

		const credential: XiaohongshuCredential = {
			version: 1,
			cookies: { ...(json.cookies ?? {}) },
			...(json.userAgent ? { userAgent: json.userAgent } : {}),
		};

		let accountInfo: XiaohongshuQrPollResult["accountInfo"];
		try {
			const client = new XiaohongshuHttpClient(credential, { fetchFn: doFetch });
			const me = await client.getSelfInfo().catch(() => null);
			if (me?.user_id && !me.guest) {
				accountInfo = {
					id: me.user_id,
					name: me.nickname?.trim() || me.red_id?.trim() || me.user_id,
					avatar: me.images || me.imageb || undefined,
				};
			} else {
				const creatorInfo = await client.getCreatorUserInfo().catch(() => null);
				if (creatorInfo?.userId) {
					accountInfo = {
						id: creatorInfo.userId,
						name: creatorInfo.userName?.trim() || creatorInfo.redId?.trim() || creatorInfo.userId,
						avatar: creatorInfo.userAvatar || undefined,
					};
				}
			}
		} catch {
			// Best-effort account info lookup.
		}

		return {
			status: "confirmed",
			message: json.message || "扫码登录成功",
			authToken: serializeXiaohongshuCredential(credential),
			accountInfo,
		};
	}

	pruneExpiredMemorySessions();

	let session = activeQrSessions.get(sessionId);
	if (!session) {
		session = (await loadQrSessionFallback(env, sessionId)) ?? undefined;
		if (session) {
			activeQrSessions.set(sessionId, session);
		}
	}

	if (!session || Date.now() - session.createdAt > QR_SESSION_TTL_MS) {
		await clearQrSession(env, sessionId);
		return {
			status: "expired",
			message: "二维码已过期，请刷新重新生成",
		};
	}

	const statusUri = "/api/sns/web/v1/login/qrcode/status";
	const params: Record<string, string> = {
		qr_id: session.qrId,
		code: session.code,
	};

	const headers = session.xhshow.signHeadersGet(
		statusUri,
		session.cookies,
		"xhs-pc-web",
		params,
		undefined,
		session.sessionManager,
	);
	const statusUrl = session.xhshow.buildUrl(`${XHS_EDITH_HOST}${statusUri}`, params);
	const res = await doFetch(statusUrl, {
		method: "GET",
		headers: {
			...buildQrBaseHeaders(session.config, session.cookies),
			...headers,
		},
	});
	mergeSetCookieHeaders(session.cookies, res.headers);

	if (res.status === 461 || res.status === 471) {
		throw new XiaohongshuCaptchaError(
			res.headers.get("verifytype") ?? "unknown",
			res.headers.get("verifyuuid") ?? "unknown",
		);
	}

	const json = await res.json().catch(() => null) as {
		success?: boolean;
		code?: number;
		msg?: string;
		data?: {
			code_status?: number;
			login_info?: {
				session?: string;
				secure_session?: string;
				user_id?: string;
			};
		};
	} | null;

	if (!res.ok || !json?.success) {
		throw new XiaohongshuApiError(
			`轮询小红书扫码状态失败 (HTTP ${res.status}${json?.code !== undefined ? `, code=${json.code}` : ""}${json?.msg ? `: ${json.msg}` : ""})`,
			{ code: json?.code, status: res.status },
		);
	}

	const codeStatus = json.data?.code_status;
	if (codeStatus === 0) {
		return { status: "waiting", message: "请打开小红书 App 扫一扫" };
	}
	if (codeStatus === 1) {
		return { status: "scanned", message: "已扫码，请在小红书 App 上确认登录" };
	}
	if (codeStatus === 3) {
		await clearQrSession(env, sessionId);
		return { status: "expired", message: "二维码已过期，请刷新重试" };
	}
	if (codeStatus !== 2) {
		return { status: "waiting", message: "正在等待扫码确认..." };
	}

	const loginInfo = json.data?.login_info;
	if (loginInfo?.session) {
		session.cookies.web_session = loginInfo.session;
	}

	let webSsk: Record<string, string> | undefined;
	const encryptedSsk = extractEncryptedSsk(json);
	if (encryptedSsk && session.sskExchange) {
		try {
			webSsk = { "xhs-pc-web": session.sskExchange.acceptEncryptedSsk(encryptedSsk) };
		} catch {
			// Optional SSK decryption failure should not abort a valid login.
		}
	}

	const credential: XiaohongshuCredential = {
		version: 1,
		cookies: { ...session.cookies },
		...(webSsk ? { webSsk } : {}),
		userAgent: session.userAgent,
	};

	let accountInfo: XiaohongshuQrPollResult["accountInfo"];
	try {
		const client = new XiaohongshuHttpClient(credential, { fetchFn: doFetch });
		const me = await client.getSelfInfo();
		if (me?.user_id && !me.guest) {
			accountInfo = {
				id: me.user_id,
				name: me.nickname?.trim() || me.red_id?.trim() || me.user_id,
				avatar: me.images || me.imageb || undefined,
			};
		}
	} catch {
		// Fall back to login_info.user_id if /user/me fails transiently.
	}

	if (!accountInfo && loginInfo?.user_id) {
		accountInfo = {
			id: loginInfo.user_id,
			name: `小红书用户(${loginInfo.user_id.slice(-6)})`,
		};
	}

	await clearQrSession(env, sessionId);

	return {
		status: "confirmed",
		message: "扫码登录成功",
		authToken: serializeXiaohongshuCredential(credential),
		accountInfo,
	};
}
