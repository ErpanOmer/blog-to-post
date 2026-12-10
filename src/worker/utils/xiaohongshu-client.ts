import {
	CryptoConfig,
	SessionManager,
	Xhshow,
	type WebSsk,
} from "@ikenxuan/xhshow-ts";

export const XHS_EDITH_HOST = "https://edith.xiaohongshu.com";
export const XHS_CREATOR_HOST = "https://creator.xiaohongshu.com";
export const XHS_UPLOAD_HOST = "https://ros-upload.xiaohongshu.com";
export const XHS_HOME_URL = "https://www.xiaohongshu.com";

export interface XiaohongshuCredential {
	version: 1;
	cookies: Record<string, string>;
	webSsk?: WebSsk;
	userAgent?: string;
}

export interface XiaohongshuSelfInfo {
	user_id?: string;
	red_id?: string;
	nickname?: string;
	desc?: string;
	images?: string;
	imageb?: string;
	guest?: boolean;
}

export interface XiaohongshuCreatorUserInfo {
	userId?: string;
	userName?: string;
	userAvatar?: string;
	userDesc?: string;
	redId?: string;
}

export interface XiaohongshuUploadPermit {
	fileIds: string[];
	token: string;
}

export interface XiaohongshuHashTag {
	id: string;
	name: string;
	type: string;
	link?: string;
}

export interface XiaohongshuTopicSearchItem {
	id?: string;
	name?: string;
	type?: string;
	link?: string;
}

export interface XiaohongshuCreateNoteResult {
	id?: string;
	note_id?: string;
	noteId?: string;
	score?: number;
}

export interface XiaohongshuCreatorNoteItem {
	id?: string;
	note_id?: string;
	display_title?: string;
	title?: string;
	desc?: string;
	time?: string;
	tab_status?: number;
	level?: number;
}

export class XiaohongshuApiError extends Error {
	readonly code?: number;
	readonly status?: number;
	readonly isAuthExpired: boolean;
	readonly isSignatureRejected: boolean;
	readonly isRiskControl: boolean;

	constructor(
		message: string,
		options: {
			code?: number;
			status?: number;
			isAuthExpired?: boolean;
			isSignatureRejected?: boolean;
			isRiskControl?: boolean;
		} = {},
	) {
		super(message);
		this.name = "XiaohongshuApiError";
		this.code = options.code;
		this.status = options.status;
		this.isAuthExpired = Boolean(options.isAuthExpired);
		this.isSignatureRejected = Boolean(options.isSignatureRejected);
		this.isRiskControl = Boolean(options.isRiskControl);
	}
}

export class XiaohongshuCaptchaError extends XiaohongshuApiError {
	readonly verifyType: string;
	readonly verifyUuid: string;

	constructor(verifyType: string, verifyUuid: string) {
		super(
			`小红书触发风控验证 (CAPTCHA type=${verifyType})，纯 HTTP 请求被拦截。请先在浏览器打开创作者平台确认账号状态；若持续触发，后续可切换为浏览器自动化执行器。`,
			{ status: 461, isRiskControl: true },
		);
		this.name = "XiaohongshuCaptchaError";
		this.verifyType = verifyType;
		this.verifyUuid = verifyUuid;
	}
}

export function parseCookieHeader(raw: string): Record<string, string> {
	const cleaned = raw.trim().replace(/^cookie\s*:\s*/i, "");
	const map: Record<string, string> = {};
	for (const segment of cleaned.split(";")) {
		const trimmed = segment.trim();
		const eqIdx = trimmed.indexOf("=");
		if (eqIdx <= 0) continue;
		const key = trimmed.slice(0, eqIdx).trim();
		const value = trimmed.slice(eqIdx + 1).trim();
		if (key && value) {
			map[key] = value;
		}
	}
	return map;
}

export function cookiesToHeader(cookies: Record<string, string>): string {
	return Object.entries(cookies)
		.filter(([key, value]) => Boolean(key.trim()) && value !== undefined && value !== "")
		.map(([key, value]) => `${key}=${value}`)
		.join("; ");
}

export function mergeSetCookieHeaders(target: Record<string, string>, headers: Headers): void {
	const rawList: string[] = [];
	const withGetSetCookie = headers as Headers & { getSetCookie?: () => string[] };
	if (typeof withGetSetCookie.getSetCookie === "function") {
		rawList.push(...withGetSetCookie.getSetCookie());
	} else {
		const combined = headers.get("set-cookie");
		if (combined) {
			rawList.push(...combined.split(/,\s*(?=[A-Za-z0-9_.-]+=)/));
		}
	}

	for (const entry of rawList) {
		const pair = entry.split(";")[0]?.trim() ?? "";
		const eqIdx = pair.indexOf("=");
		if (eqIdx <= 0) continue;
		const key = pair.slice(0, eqIdx).trim();
		const value = pair.slice(eqIdx + 1).trim();
		if (key && value) {
			target[key] = value;
		}
	}
}

export function parseXiaohongshuCredential(rawToken: string): XiaohongshuCredential {
	const trimmed = rawToken.trim();
	if (!trimmed) {
		return { version: 1, cookies: {} };
	}

	let cookies: Record<string, string> = {};
	let webSsk: WebSsk | undefined;
	let userAgent: string | undefined;

	if (trimmed.startsWith("{")) {
		try {
			const parsed = JSON.parse(trimmed) as Record<string, unknown>;
			if (
				typeof parsed.authToken === "string"
				&& parsed.authToken.trim()
				&& parsed.authToken.trim() !== trimmed
			) {
				return parseXiaohongshuCredential(parsed.authToken);
			}
			if (parsed.cookies && typeof parsed.cookies === "object" && !Array.isArray(parsed.cookies)) {
				for (const [key, value] of Object.entries(parsed.cookies as Record<string, unknown>)) {
					if (typeof value === "string" && value.trim()) {
						cookies[key.trim()] = value.trim();
					}
				}
			} else if (typeof parsed.cookie === "string") {
				cookies = parseCookieHeader(parsed.cookie);
			}
			if (parsed.webSsk && typeof parsed.webSsk === "object" && !Array.isArray(parsed.webSsk)) {
				const ssk: WebSsk = {};
				for (const [key, value] of Object.entries(parsed.webSsk as Record<string, unknown>)) {
					if (typeof value === "string" && value.trim()) {
						ssk[key] = value.trim();
					}
				}
				if (Object.keys(ssk).length > 0) webSsk = ssk;
			}
			if (typeof parsed.userAgent === "string" && parsed.userAgent.trim()) {
				userAgent = parsed.userAgent.trim();
			}
		} catch {
			cookies = parseCookieHeader(trimmed);
		}
	} else {
		cookies = parseCookieHeader(trimmed);
	}

	if (cookies.a1 && !cookies.webId) {
		cookies.webId = Xhshow.generateWebId(cookies.a1);
	}

	return {
		version: 1,
		cookies,
		...(webSsk ? { webSsk } : {}),
		...(userAgent ? { userAgent } : {}),
	};
}

export function serializeXiaohongshuCredential(credential: XiaohongshuCredential): string {
	return JSON.stringify({
		version: 1,
		cookies: credential.cookies,
		...(credential.webSsk && Object.keys(credential.webSsk).length > 0 ? { webSsk: credential.webSsk } : {}),
		...(credential.userAgent ? { userAgent: credential.userAgent } : {}),
	});
}

export class XiaohongshuHttpClient {
	readonly config: CryptoConfig;
	readonly xhshow: Xhshow;
	readonly session: SessionManager;
	readonly cookies: Record<string, string>;
	private readonly fetchFn: typeof fetch;
	private userId?: string;

	constructor(
		credential: XiaohongshuCredential,
		options: { fetchFn?: typeof fetch; userId?: string } = {},
	) {
		this.cookies = { ...credential.cookies };
		if (this.cookies.a1 && !this.cookies.webId) {
			this.cookies.webId = Xhshow.generateWebId(this.cookies.a1);
		}
		this.config = credential.userAgent
			? new CryptoConfig().forUserAgent(credential.userAgent)
			: new CryptoConfig();
		this.xhshow = new Xhshow(this.config);
		this.session = new SessionManager(this.config, { webSsk: credential.webSsk });
		const rawFetch = options.fetchFn;
		// Always wrap fetch in an arrow closure so workerd never sees a non-global `this` binding.
		this.fetchFn = rawFetch
			? (input, init) => rawFetch(input, init)
			: (input, init) => fetch(input, init);
		this.userId = options.userId;
	}

	setUserId(userId?: string): void {
		this.userId = userId?.trim() || undefined;
	}

	private ensureRequiredCookies(): void {
		if (!this.cookies.a1 || !this.cookies.web_session) {
			throw new XiaohongshuApiError(
				"小红书凭证缺少必要字段（需要包含 a1 和 web_session Cookie），请重新扫码登录或粘贴完整 Cookie。",
				{ isAuthExpired: true },
			);
		}
	}

	private baseHeaders(origin: string): Record<string, string> {
		return {
			"user-agent": this.config.PUBLIC_USERAGENT,
			"content-type": "application/json;charset=UTF-8",
			accept: "application/json, text/plain, */*",
			cookie: cookiesToHeader(this.cookies),
			origin,
			referer: `${origin}/`,
		};
	}

	private creatorHost(uri: string): string {
		return uri.startsWith("/api/galaxy/") ? XHS_CREATOR_HOST : XHS_EDITH_HOST;
	}

	private async parseApiResponse<T>(res: Response): Promise<T> {
		mergeSetCookieHeaders(this.cookies, res.headers);

		if (res.status === 461 || res.status === 471) {
			throw new XiaohongshuCaptchaError(
				res.headers.get("verifytype") ?? "unknown",
				res.headers.get("verifyuuid") ?? "unknown",
			);
		}

		const text = await res.text();
		if (!text) {
			if (!res.ok) {
				throw new XiaohongshuApiError(`小红书接口返回空响应 (HTTP ${res.status})`, {
					status: res.status,
					isSignatureRejected: res.status === 406,
				});
			}
			return {} as T;
		}

		let parsed: Record<string, unknown>;
		try {
			parsed = JSON.parse(text) as Record<string, unknown>;
		} catch {
			throw new XiaohongshuApiError(
				`小红书接口返回非 JSON 响应 (HTTP ${res.status}): ${text.slice(0, 160)}`,
				{ status: res.status },
			);
		}

		if (parsed.success === true) {
			return (parsed.data ?? parsed) as T;
		}

		const code = typeof parsed.code === "number" ? parsed.code : undefined;
		const msg = typeof parsed.msg === "string" && parsed.msg.trim()
			? parsed.msg.trim()
			: (typeof parsed.message === "string" ? parsed.message.trim() : "");

		if (res.status === 406 || code === 300015) {
			throw new XiaohongshuApiError(
				`小红书请求签名被拒 (HTTP ${res.status}${code !== undefined ? `, code=${code}` : ""})，可能因平台签名规则升级。`,
				{ code, status: res.status, isSignatureRejected: true },
			);
		}
		if (code === -100 || code === -101) {
			throw new XiaohongshuApiError(
				`小红书登录态已过期或 Cookie 不完整 (code=${code}${msg ? `: ${msg}` : ""})，请重新扫码登录。`,
				{ code, status: res.status, isAuthExpired: true },
			);
		}
		if (code === 300012) {
			throw new XiaohongshuApiError(
				"当前出口 IP 被小红书风控限制 (code=300012)，请检查代理或切换网络环境。",
				{ code, status: res.status, isRiskControl: true },
			);
		}
		if (code === -104) {
			throw new XiaohongshuApiError(
				`当前账号无该接口权限 (code=-104${msg ? `: ${msg}` : ""})。`,
				{ code, status: res.status, isRiskControl: true },
			);
		}

		throw new XiaohongshuApiError(
			`小红书接口调用失败 (HTTP ${res.status}${code !== undefined ? `, code=${code}` : ""}${msg ? `: ${msg}` : ""})`,
			{ code, status: res.status },
		);
	}

	async mainGet<T>(uri: string, params?: Record<string, string | number>): Promise<T> {
		this.ensureRequiredCookies();
		const url = this.xhshow.buildUrl(`${XHS_EDITH_HOST}${uri}`, params ?? null);
		const send = (signFormat: "xys" | "xyw") => {
			const signHeaders = this.xhshow.signHeadersGet(
				uri,
				this.cookies,
				"xhs-pc-web",
				params ?? null,
				undefined,
				this.session,
				signFormat,
				this.userId,
			);
			return this.fetchFn(url, {
				method: "GET",
				headers: {
					...this.baseHeaders(XHS_HOME_URL),
					...signHeaders,
				},
			});
		};

		let res = await send("xys");
		if (res.status === 406) {
			await res.text().catch(() => "");
			res = await send("xyw");
		}
		return await this.parseApiResponse<T>(res);
	}

	async mainPost<T>(uri: string, payload: Record<string, unknown>): Promise<T> {
		this.ensureRequiredCookies();
		const url = `${XHS_EDITH_HOST}${uri}`;
		const body = this.xhshow.buildJsonBody(payload);
		const send = (signFormat: "xys" | "xyw") => {
			const signHeaders = this.xhshow.signHeadersPost(
				uri,
				this.cookies,
				"xhs-pc-web",
				payload,
				undefined,
				this.session,
				signFormat,
				this.userId,
			);
			return this.fetchFn(url, {
				method: "POST",
				headers: {
					...this.baseHeaders(XHS_HOME_URL),
					...signHeaders,
				},
				body,
			});
		};

		let res = await send("xys");
		if (res.status === 406) {
			await res.text().catch(() => "");
			res = await send("xyw");
		}
		return await this.parseApiResponse<T>(res);
	}

	async creatorGet<T>(uri: string, params?: Record<string, string | number>): Promise<T> {
		this.ensureRequiredCookies();
		const host = this.creatorHost(uri);
		const url = this.xhshow.buildUrl(`${host}${uri}`, params ?? null);
		const signHeaders = this.xhshow.signHeadersGet(
			uri,
			this.cookies,
			"ugc",
			params ?? null,
			undefined,
			this.session,
			"xyw",
			this.userId,
		);
		const res = await this.fetchFn(url, {
			method: "GET",
			headers: {
				...this.baseHeaders(XHS_CREATOR_HOST),
				...signHeaders,
			},
		});
		return await this.parseApiResponse<T>(res);
	}

	async creatorPost<T>(
		uri: string,
		payload: Record<string, unknown>,
		options: { xRap?: boolean } = {},
	): Promise<T> {
		this.ensureRequiredCookies();
		const host = this.creatorHost(uri);
		const url = `${host}${uri}`;
		const body = this.xhshow.buildJsonBody(payload);
		const signHeaders = this.xhshow.signHeadersPost(
			uri,
			this.cookies,
			"ugc",
			payload,
			undefined,
			this.session,
			"xyw",
			this.userId,
			Boolean(options.xRap),
		);
		const res = await this.fetchFn(url, {
			method: "POST",
			headers: {
				...this.baseHeaders(XHS_CREATOR_HOST),
				...signHeaders,
			},
			body,
		});
		return await this.parseApiResponse<T>(res);
	}

	async getSelfInfo(): Promise<XiaohongshuSelfInfo> {
		const info = await this.mainGet<XiaohongshuSelfInfo>("/api/sns/web/v2/user/me");
		if (info?.user_id && !info.guest) {
			this.setUserId(info.user_id);
		}
		return info;
	}

	async getCreatorUserInfo(): Promise<XiaohongshuCreatorUserInfo> {
		const info = await this.creatorGet<XiaohongshuCreatorUserInfo>("/api/galaxy/user/info");
		if (info?.userId) {
			this.setUserId(info.userId);
		}
		return info;
	}

	async getUploadPermit(count = 1): Promise<XiaohongshuUploadPermit> {
		const data = await this.creatorGet<{
			uploadTempPermits?: Array<{ fileIds?: string[]; token?: string }>;
		}>("/api/media/v1/upload/web/permit", {
			biz_name: "spectrum",
			scene: "image",
			file_count: count,
			version: 1,
			source: "web",
		});

		const permit = data?.uploadTempPermits?.[0];
		const fileIds = permit?.fileIds?.filter((id): id is string => typeof id === "string" && id.trim().length > 0) ?? [];
		const token = permit?.token?.trim() ?? "";
		if (fileIds.length === 0 || !token) {
			throw new XiaohongshuApiError("获取小红书图片上传凭证失败：返回缺少 fileIds 或 token");
		}
		return { fileIds, token };
	}

	async uploadImageBytes(
		fileId: string,
		token: string,
		bytes: Uint8Array,
		contentType: string,
	): Promise<{ previewUrl?: string }> {
		const body = new Blob([new Uint8Array(bytes)], { type: contentType });
		const res = await this.fetchFn(`${XHS_UPLOAD_HOST}/${fileId}`, {
			method: "PUT",
			headers: {
				"X-Cos-Security-Token": token,
				"Content-Type": contentType,
				"User-Agent": this.config.PUBLIC_USERAGENT,
				Origin: XHS_CREATOR_HOST,
				Referer: `${XHS_CREATOR_HOST}/`,
			},
			body,
		});
		if (!res.ok) {
			throw new XiaohongshuApiError(`上传图片到小红书对象存储失败 (HTTP ${res.status})`, {
				status: res.status,
			});
		}
		const previewUrl = res.headers.get("x-ros-preview-url") ?? undefined;
		return { previewUrl };
	}

	async searchTopics(keyword: string): Promise<XiaohongshuTopicSearchItem[]> {
		const data = await this.creatorPost<{
			topic_info_dtos?: XiaohongshuTopicSearchItem[];
		}>("/web_api/sns/v1/search/topic", {
			keyword,
			suggest_topic_request: { title: "", desc: "" },
			page: { page_size: 10, page: 1 },
		});
		return Array.isArray(data?.topic_info_dtos) ? data.topic_info_dtos : [];
	}

	async createImageNote(params: {
		title: string;
		desc: string;
		fileIds: string[];
		hashTags: XiaohongshuHashTag[];
		isPrivate: boolean;
		postTime?: number | null;
	}): Promise<XiaohongshuCreateNoteResult> {
		const businessBinds = {
			version: 1,
			noteId: 0,
			noteOrderBind: {},
			notePostTiming: { postTime: params.postTime ?? null },
			noteCollectionBind: { id: "" },
		};

		const payload = {
			common: {
				type: "normal",
				title: params.title,
				note_id: "",
				desc: params.desc,
				source: '{"type":"web","ids":"","extraInfo":"{\\"subType\\":\\"official\\"}"}',
				business_binds: JSON.stringify(businessBinds),
				ats: [],
				hash_tag: params.hashTags,
				post_loc: {},
				privacy_info: { op_type: 1, type: params.isPrivate ? 1 : 0 },
			},
			image_info: {
				images: params.fileIds.map((fileId) => ({
					file_id: fileId,
					metadata: { source: -1 },
				})),
			},
			video_info: null,
		};

		return await this.creatorPost<XiaohongshuCreateNoteResult>("/web_api/sns/v2/note", payload, {
			xRap: true,
		});
	}

	async getCreatorNotes(page = 0): Promise<XiaohongshuCreatorNoteItem[]> {
		const data = await this.creatorGet<{ notes?: XiaohongshuCreatorNoteItem[] }>(
			"/api/galaxy/v2/creator/note/user/posted",
			{ tab: 0, page },
		);
		return Array.isArray(data?.notes) ? data.notes : [];
	}

	async deleteNote(noteId: string): Promise<void> {
		await this.creatorPost("/api/galaxy/creator/note/delete", { note_id: noteId });
	}
}
