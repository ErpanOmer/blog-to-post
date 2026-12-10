import { describe, expect, it, vi } from "vitest";
import type { Article } from "@/shared/types";
import type { Env } from "@/worker/types";
import XiaohongshuAccountService from "@/worker/accounts/xiaohongshu";
import {
	XiaohongshuCaptchaError,
	parseXiaohongshuCredential,
	serializeXiaohongshuCredential,
} from "@/worker/utils/xiaohongshu-client";
import {
	createXiaohongshuQrSession,
	pollXiaohongshuQrSession,
} from "@/worker/services/xiaohongshu-auth";
import {
	buildDefaultXiaohongshuMeta,
	saveXiaohongshuPack,
} from "@/worker/services/xiaohongshu-pack";
import {
	ProxyImageValidationError,
	validateProxyImageUrl,
} from "@/worker/services/xiaohongshu-image-proxy";

const SAMPLE_A1 = "19426f9a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f850000123456";
const SAMPLE_COOKIE_STRING = `a1=${SAMPLE_A1}; web_session=040069b3ca26863c3a3104ff24354b1934e0d2`;
const VALID_PNG_DATA_URI =
	"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function jsonResponse(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			"content-type": "application/json; charset=utf-8",
			...extraHeaders,
		},
	});
}

function makeArticle(overrides: Partial<Article> = {}): Article {
	return {
		id: "art-xhs-1",
		title: "一个超过二十个字符的技术博客测试标题用于验证截断逻辑",
		content: `正文内容。\n\n![示例图](${VALID_PNG_DATA_URI})\n`,
		summary: "这是文章摘要，用来验证小红书正文组装。",
		tags: ["前端开发", "TypeScript"],
		coverImage: VALID_PNG_DATA_URI,
		platform: "xiaohongshu",
		status: "draft",
		createdAt: 1000,
		updatedAt: 1000,
		...overrides,
	};
}

function makeMockEnv(): Env {
	const kvStore = new Map<string, string>();
	return {
		DB: {
			prepare: () => ({
				bind: () => ({
					first: async () => null,
					all: async () => ({ results: [] }),
					run: async () => ({ success: true }),
				}),
			}),
			batch: async () => [],
		} as unknown as D1Database,
		PROMPTS: {
			get: async (key: string) => kvStore.get(key) ?? null,
			put: async (key: string, value: string) => {
				kvStore.set(key, value);
			},
			delete: async (key: string) => {
				kvStore.delete(key);
			},
		} as unknown as KVNamespace,
		DRAFTS: {
			get: async () => null,
			put: async () => undefined,
			delete: async () => undefined,
		} as unknown as R2Bucket,
	};
}

describe("XiaohongshuAccountService & pure HTTP signing", () => {
	it("parses both raw Cookie strings and structured JSON credentials and derives webId", () => {
		const fromRaw = parseXiaohongshuCredential(`Cookie: ${SAMPLE_COOKIE_STRING}`);
		expect(fromRaw.cookies.a1).toBe(SAMPLE_A1);
		expect(fromRaw.cookies.web_session).toBe("040069b3ca26863c3a3104ff24354b1934e0d2");
		expect(fromRaw.cookies.webId).toHaveLength(32);

		const serialized = serializeXiaohongshuCredential({
			version: 1,
			cookies: fromRaw.cookies,
			webSsk: { "xhs-pc-web": "dummy-ssk" },
		});
		const fromJson = parseXiaohongshuCredential(serialized);
		expect(fromJson.cookies.a1).toBe(SAMPLE_A1);
		expect(fromJson.webSsk?.["xhs-pc-web"]).toBe("dummy-ssk");

		const fromWrappedPayload = parseXiaohongshuCredential(
			JSON.stringify({ platform: "xiaohongshu", authToken: SAMPLE_COOKIE_STRING }),
		);
		expect(fromWrappedPayload.cookies.a1).toBe(SAMPLE_A1);
		expect(fromWrappedPayload.cookies.web_session).toBe("040069b3ca26863c3a3104ff24354b1934e0d2");
	});

	it("never invokes fetch with a non-global `this` binding (workerd Illegal invocation regression)", async () => {
		const strictFetch = function (this: unknown) {
			if (this !== undefined && this !== globalThis) {
				throw new TypeError("Illegal invocation: incorrect this reference");
			}
			return Promise.resolve(
				jsonResponse({
					success: true,
					code: 0,
					data: { user_id: "u-workerd", nickname: "WorkerdSafe", guest: false },
				}),
			);
		} as unknown as typeof fetch;

		const service = new XiaohongshuAccountService(SAMPLE_COOKIE_STRING, undefined, strictFetch);
		const verified = await service.verify();
		expect(verified.valid).toBe(true);
		expect(verified.accountInfo?.name).toBe("WorkerdSafe");
	});

	it("falls back to /api/galaxy/user/info when /user/me returns non-auth error", async () => {
		const fallbackFetch = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/api/sns/web/v2/user/me")) {
				return new Response("verify required", {
					status: 461,
					headers: { verifytype: "124", verifyuuid: "uuid-1" },
				});
			}
			if (url.includes("/api/galaxy/user/info")) {
				return jsonResponse({
					success: true,
					code: 0,
					data: {
						userId: "creator-1",
						userName: "创作者回退号",
						userAvatar: "https://sns-avatar-qc.xhscdn.com/c1.jpg",
					},
				});
			}
			return jsonResponse({ success: false }, 404);
		}) as unknown as typeof fetch;

		const service = new XiaohongshuAccountService(SAMPLE_COOKIE_STRING, undefined, fallbackFetch);
		const verified = await service.verify();
		expect(verified.valid).toBe(true);
		expect(verified.accountInfo?.id).toBe("creator-1");
		expect(verified.accountInfo?.name).toBe("创作者回退号");
	});

	it("verifies logged-in user and rejects guest or captcha responses", async () => {
		const validFetch = vi.fn(async () =>
			jsonResponse({
				success: true,
				code: 0,
				data: {
					user_id: "62be65ce000000001b026a67",
					nickname: "技术博主小李",
					images: "https://sns-avatar-qc.xhscdn.com/avatar.jpg",
					guest: false,
				},
			}),
		) as unknown as typeof fetch;

		const service = new XiaohongshuAccountService(SAMPLE_COOKIE_STRING, undefined, validFetch);
		const verified = await service.verify();
		expect(verified.valid).toBe(true);
		expect(verified.accountInfo?.id).toBe("62be65ce000000001b026a67");
		expect(verified.accountInfo?.name).toBe("技术博主小李");

		const guestFetch = vi.fn(async () =>
			jsonResponse({
				success: true,
				code: 0,
				data: { user_id: "guest-123", guest: true },
			}),
		) as unknown as typeof fetch;
		const guestService = new XiaohongshuAccountService(SAMPLE_COOKIE_STRING, undefined, guestFetch);
		const guestResult = await guestService.verify();
		expect(guestResult.valid).toBe(false);
		expect(guestResult.message).toContain("游客状态");

		const captchaFetch = vi.fn(async () =>
			new Response("verify required", {
				status: 461,
				headers: { verifytype: "124", verifyuuid: "uuid-abc" },
			}),
		) as unknown as typeof fetch;
		const captchaService = new XiaohongshuAccountService(SAMPLE_COOKIE_STRING, undefined, captchaFetch);
		const captchaResult = await captchaService.verify();
		expect(captchaResult.valid).toBe(false);
		expect(captchaResult.message).toContain("CAPTCHA type=124");
	});

	it("uploads image via permit + COS PUT and rejects SVG", async () => {
		const calls: Array<{ url: string; method: string; headers: Headers }> = [];
		const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const method = (init?.method ?? "GET").toUpperCase();
			calls.push({ url, method, headers: new Headers(init?.headers) });
			if (url.includes("/api/media/v1/upload/web/permit")) {
				return jsonResponse({
					success: true,
					data: {
						uploadTempPermits: [{ fileIds: ["1040g00832abc"], token: "cos-temp-token" }],
					},
				});
			}
			if (url.includes("ros-upload.xiaohongshu.com/1040g00832abc")) {
				return new Response("", { status: 200 });
			}
			return jsonResponse({ success: false }, 404);
		}) as unknown as typeof fetch;

		const service = new XiaohongshuAccountService(SAMPLE_COOKIE_STRING, undefined, mockFetch);
		const uploadResult = await service.imageUpload(VALID_PNG_DATA_URI);
		expect(uploadResult.success).toBe(true);
		expect(uploadResult.message).toBe("1040g00832abc");
		expect(uploadResult.url).toBe("https://sns-webpic-qc.xhscdn.com/1040g00832abc");

		const putCall = calls.find((c) => c.method === "PUT");
		expect(putCall?.headers.get("X-Cos-Security-Token")).toBe("cos-temp-token");
		expect(putCall?.headers.get("Content-Type")).toBe("image/png");

		const svgResult = await service.imageUpload("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'></svg>");
		expect(svgResult.success).toBe(false);
		expect(svgResult.message).toContain("SVG");
	});

	it("creates ONE private note in draftOnly mode and enforces 20-char title limit", async () => {
		const noteSubmissions: Array<{ headers: Headers; body: Record<string, unknown> }> = [];
		const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.includes("/api/media/v1/upload/web/permit")) {
				return jsonResponse({
					success: true,
					data: { uploadTempPermits: [{ fileIds: ["file-id-1"], token: "tok-1" }] },
				});
			}
			if (url.includes("ros-upload.xiaohongshu.com")) {
				return new Response("", { status: 200 });
			}
			if (url.includes("/web_api/sns/v1/search/topic")) {
				return jsonResponse({
					success: true,
					data: { topic_info_dtos: [{ id: "t-1", name: "前端开发", type: "topic" }] },
				});
			}
			if (url.includes("/web_api/sns/v2/note")) {
				noteSubmissions.push({
					headers: new Headers(init?.headers),
					body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
				});
				return jsonResponse({ success: true, data: { id: "6756abcd0000000001020304" } });
			}
			return jsonResponse({ success: false }, 404);
		}) as unknown as typeof fetch;

		const service = new XiaohongshuAccountService(SAMPLE_COOKIE_STRING, undefined, mockFetch);
		service.setDraftOnlyMode(true);
		const draft = await service.articleDraft(makeArticle());

		expect(draft).not.toBeNull();
		expect(draft?.id).toBe("6756abcd0000000001020304");
		expect(draft?.url).toBe("https://www.xiaohongshu.com/explore/6756abcd0000000001020304");
		expect(noteSubmissions).toHaveLength(1);

		const submitted = noteSubmissions[0];
		const common = submitted.body.common as { title: string; privacy_info: { type: number }; desc: string };
		expect(Array.from(common.title).length).toBeLessThanOrEqual(20);
		expect(common.privacy_info.type).toBe(1); // private (仅自己可见)
		expect(submitted.headers.get("x-s")?.startsWith("XYW_")).toBe(true);
		expect(submitted.headers.get("x-rap-param")).toBeTruthy();
	});

	it("uploads in articleDraft without posting a duplicate note, then publishes public note in articlePublish when draftOnly=false", async () => {
		const noteSubmissions: Array<Record<string, unknown>> = [];
		const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			if (url.includes("/api/media/v1/upload/web/permit")) {
				return jsonResponse({
					success: true,
					data: { uploadTempPermits: [{ fileIds: ["file-id-pub"], token: "tok-pub" }] },
				});
			}
			if (url.includes("ros-upload.xiaohongshu.com")) {
				return new Response("", { status: 200 });
			}
			if (url.includes("/web_api/sns/v1/search/topic")) {
				return jsonResponse({ success: true, data: { topic_info_dtos: [] } });
			}
			if (url.includes("/web_api/sns/v2/note")) {
				noteSubmissions.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
				return jsonResponse({ success: true, data: { id: "6756pub0000000000000001" } });
			}
			return jsonResponse({ success: false }, 404);
		}) as unknown as typeof fetch;

		const service = new XiaohongshuAccountService(SAMPLE_COOKIE_STRING, undefined, mockFetch);
		service.setDraftOnlyMode(false);

		const article = makeArticle();
		const draft = await service.articleDraft(article);
		expect(draft?.id.startsWith("xhs-prepared-")).toBe(true);
		expect(noteSubmissions).toHaveLength(0);

		const publishResult = await service.articlePublish({ ...article, draftId: draft!.id });
		expect(publishResult.success).toBe(true);
		expect(publishResult.articleId).toBe("6756pub0000000000000001");
		expect(noteSubmissions).toHaveLength(1);
		const common = noteSubmissions[0].common as { privacy_info: { type: number } };
		expect(common.privacy_info.type).toBe(0); // public (公开可见)
	});

	it("handles QR login create and status polling lifecycle (waiting -> scanned -> confirmed)", async () => {
		const env = makeMockEnv();
		let pollStep = 0;

		const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes("/api/sns/web/v1/login/activate")) {
				return jsonResponse(
					{ success: true, code: 0, data: { session: "guest-session-1" } },
					200,
					{ "set-cookie": "web_session=guest-session-1; Path=/; HttpOnly" },
				);
			}
			if (url.includes("/api/sns/web/v1/login/qrcode/create")) {
				return jsonResponse({
					success: true,
					code: 0,
					data: {
						qr_id: "qr-999",
						code: "654321",
						url: "https://www.xiaohongshu.com/mobile/login?qrId=qr-999",
					},
				});
			}
			if (url.includes("/api/sns/web/v1/login/qrcode/status")) {
				pollStep += 1;
				if (pollStep === 1) {
					return jsonResponse({ success: true, code: 0, data: { code_status: 0 } });
				}
				if (pollStep === 2) {
					return jsonResponse({ success: true, code: 0, data: { code_status: 1 } });
				}
				return jsonResponse(
					{
						success: true,
						code: 0,
						data: {
							code_status: 2,
							login_info: {
								session: "real-user-session-xyz",
								user_id: "u-888",
							},
						},
					},
					200,
					{ "set-cookie": "web_session=real-user-session-xyz; Path=/; HttpOnly" },
				);
			}
			if (url.includes("/api/sns/web/v2/user/me")) {
				return jsonResponse({
					success: true,
					code: 0,
					data: {
						user_id: "u-888",
						nickname: "扫码测试号",
						images: "https://sns-avatar-qc.xhscdn.com/u888.jpg",
						guest: false,
					},
				});
			}
			return jsonResponse({ success: false }, 404);
		}) as unknown as typeof fetch;

		const created = await createXiaohongshuQrSession(env, mockFetch);
		expect(created.qrId).toBe("qr-999");
		expect(created.url).toContain("qrId=qr-999");

		const s1 = await pollXiaohongshuQrSession(env, created.sessionId, mockFetch);
		expect(s1.status).toBe("waiting");

		const s2 = await pollXiaohongshuQrSession(env, created.sessionId, mockFetch);
		expect(s2.status).toBe("scanned");

		const s3 = await pollXiaohongshuQrSession(env, created.sessionId, mockFetch);
		expect(s3.status).toBe("confirmed");
		expect(s3.accountInfo?.id).toBe("u-888");
		expect(s3.accountInfo?.name).toBe("扫码测试号");
		expect(s3.authToken).toBeTruthy();

		const parsedToken = parseXiaohongshuCredential(s3.authToken!);
		expect(parsedToken.cookies.web_session).toBe("real-user-session-xyz");
		expect(parsedToken.cookies.a1).toHaveLength(52);
	});

	it("surfaces XiaohongshuCaptchaError cleanly", () => {
		const err = new XiaohongshuCaptchaError("124", "uuid-1");
		expect(err.isRiskControl).toBe(true);
		expect(err.message).toContain("CAPTCHA type=124");
	});

	it("delegates draftOnly and full publish to xhs-browser sidecar when XHS_BROWSER_BASE_URL is configured", async () => {
		const env: Env = {
			...makeMockEnv(),
			XHS_BROWSER_BASE_URL: "http://xhs-browser:18474",
			XHS_BROWSER_API_KEY: "secret-sidecar-key",
		};
		const calls: Array<{ url: string; headers: Headers; body: Record<string, unknown> }> = [];
		const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			calls.push({
				url,
				headers: new Headers(init?.headers),
				body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
			});
			const body = JSON.parse(String(init?.body ?? "{}")) as { draftOnly?: boolean };
			return jsonResponse({
				success: true,
				mode: body.draftOnly ? "draft" : "published",
				noteId: body.draftOnly ? "xhs-draft-001" : "6756abcd0000000001020399",
				url: body.draftOnly
					? "https://creator.xiaohongshu.com/new/note-manager"
					: "https://www.xiaohongshu.com/explore/6756abcd0000000001020399",
				message: body.draftOnly ? "已保存至小红书创作者中心草稿箱" : "小红书笔记发布成功",
				traces: [{ stage: "xhs_browser_done", message: "sidecar ok" }],
			});
		}) as unknown as typeof fetch;

		const traces: Array<{ stage: string; message: string }> = [];
		const service = new XiaohongshuAccountService(SAMPLE_COOKIE_STRING, env, mockFetch);
		service.setPublishTraceLogger(async (evt) => {
			traces.push({ stage: evt.stage, message: evt.message });
		});

		// Draft-only mode
		service.setDraftOnlyMode(true);
		const draft = await service.articleDraft(makeArticle());
		expect(draft?.id).toBe("xhs-draft-001");
		expect(draft?.url).toBe("https://creator.xiaohongshu.com/new/note-manager");
		expect(calls).toHaveLength(1);
		expect(calls[0].url).toBe("http://xhs-browser:18474/publish");
		expect(calls[0].headers.get("x-xhs-browser-token")).toBe("secret-sidecar-key");
		expect(calls[0].body.draftOnly).toBe(true);
		expect(traces.some((t) => t.stage === "xhs_browser_done")).toBe(true);

		// Full publish mode: articleDraft caches assets without calling /publish, articlePublish calls once with draftOnly=false.
		service.setDraftOnlyMode(false);
		const prepared = await service.articleDraft(makeArticle());
		expect(prepared?.id.startsWith("xhs-browser-prepared-")).toBe(true);
		expect(calls).toHaveLength(1);

		const published = await service.articlePublish({ ...makeArticle(), draftId: prepared!.id });
		expect(published.success).toBe(true);
		expect(published.articleId).toBe("6756abcd0000000001020399");
		expect(calls).toHaveLength(2);
		expect(calls[1].body.draftOnly).toBe(false);
	});

	it("delegates QR login create/poll to xhs-browser sidecar when XHS_BROWSER_BASE_URL is configured", async () => {
		const env: Env = {
			...makeMockEnv(),
			XHS_BROWSER_BASE_URL: "http://xhs-browser:18474",
			XHS_BROWSER_API_KEY: "secret-qr-key",
		};
		const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const headers = new Headers(init?.headers);
			if (url === "http://xhs-browser:18474/qrcode/create") {
				expect(headers.get("x-xhs-browser-token")).toBe("secret-qr-key");
				return jsonResponse({
					sessionId: "sidecar-sess-1",
					qrId: "qr-sidecar-1",
					url: "",
					qrImageDataUrl: "data:image/png;base64,AAAA",
					expiresAt: Date.now() + 240000,
				});
			}
			if (url === "http://xhs-browser:18474/qrcode/sidecar-sess-1/status") {
				return jsonResponse({
					status: "confirmed",
					message: "扫码登录成功",
					cookies: { a1: SAMPLE_A1, web_session: "browser-session-123" },
					userAgent: "Chrome/136",
				});
			}
			if (url.includes("/api/sns/web/v2/user/me")) {
				return jsonResponse({
					success: true,
					code: 0,
					data: { user_id: "u-sidecar", nickname: "侧车扫码号", guest: false },
				});
			}
			return jsonResponse({ success: false }, 404);
		}) as unknown as typeof fetch;

		const created = await createXiaohongshuQrSession(env, mockFetch);
		expect(created.sessionId).toBe("sidecar-sess-1");
		expect(created.qrImageDataUrl).toBe("data:image/png;base64,AAAA");

		const polled = await pollXiaohongshuQrSession(env, created.sessionId, mockFetch);
		expect(polled.status).toBe("confirmed");
		expect(polled.accountInfo?.name).toBe("侧车扫码号");
		expect(parseXiaohongshuCredential(polled.authToken!).cookies.web_session).toBe("browser-session-123");
	});

	it("preserves images 1:1 in cardMarkdown, persists fontSize, and blocks SSRF targets in image proxy", async () => {
		const env = makeMockEnv();
		const articleMd = "## 第一章\n\n![系统架构图](https://cdn.example.com/arch.png)\n\n正文内容。";

		const defaults = buildDefaultXiaohongshuMeta({
			title: "为什么技术极强的前端，往往当不好前端 Team Leader？",
			content: articleMd,
		});
		expect(defaults.title).not.toMatch(/前端\s*T$/);
		expect(defaults.cardMarkdown).toContain("![系统架构图](https://cdn.example.com/arch.png)");
		expect(defaults.body).not.toContain("https://cdn.example.com/arch.png");

		const saved = await saveXiaohongshuPack(env, "art-book-1", {
			title: "技术管理读书笔记",
			body: "正文配文",
			tags: ["技术管理"],
			cardMarkdown: articleMd,
			themeId: "fresh-notes",
			fontSize: "lg",
			sourceMode: "md2card",
		});
		expect(saved.cardMarkdown).toContain("![系统架构图](https://cdn.example.com/arch.png)");
		expect(saved.fontSize).toBe("lg");
		expect(saved.sourceMode).toBe("md2card");

		expect(validateProxyImageUrl("https://cdn.jsdelivr.net/gh/user/repo/a.png").hostname).toBe("cdn.jsdelivr.net");
		for (const blocked of [
			"http://localhost:18473/api/health",
			"http://127.0.0.1/test.png",
			"http://192.168.1.232/a.png",
			"http://10.0.0.1/a.png",
			"http://169.254.169.254/latest/meta-data/",
			"http://xhs-browser:18474/healthz",
			"file:///etc/passwd",
		]) {
			expect(() => validateProxyImageUrl(blocked)).toThrow(ProxyImageValidationError);
		}
	});
});
