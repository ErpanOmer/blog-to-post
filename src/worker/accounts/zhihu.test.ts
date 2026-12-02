import { describe, expect, it, vi } from "vitest";
import type { Article } from "@/shared/types";
import ZhihuAccountService from "./zhihu";

const article: Article = {
	id: "article-1",
	title: "测试文章",
	content: "正文",
	platform: "zhihu",
	status: "draft",
	createdAt: 0,
	updatedAt: 0,
};

describe("知乎草稿的账号检查", () => {
	it("登录态失效时提示更新 Cookie，并在处理文章前停止", async () => {
		const service = new ZhihuAccountService("test-cookie");
		const internals = service as unknown as {
			request: ReturnType<typeof vi.fn>;
			resolveArticleHtml: ReturnType<typeof vi.fn>;
		};
		internals.request = vi.fn().mockRejectedValue(new Error('Request failed (401): {"error":{"message":"ERR_TICKET_NOT_EXIST"}}'));
		internals.resolveArticleHtml = vi.fn();
		const trace = vi.fn();
		service.setPublishTraceLogger(trace);

		await expect(service.articleDraft(article)).rejects.toThrow("请更新 Cookie 并重新验证账号");
		expect(internals.request).toHaveBeenCalledTimes(1);
		expect(internals.resolveArticleHtml).not.toHaveBeenCalled();
		expect(trace).toHaveBeenCalledWith(expect.objectContaining({
			stage: "zhihu_article_draft_failed",
			level: "error",
			message: expect.stringContaining("请更新 Cookie"),
		}));
	});

	it("保留其他账号检查错误，避免误报 Cookie 失效", async () => {
		const service = new ZhihuAccountService("test-cookie");
		const internals = service as unknown as { request: ReturnType<typeof vi.fn> };
		internals.request = vi.fn().mockRejectedValue(new Error("Request failed (403): forbidden"));

		await expect(service.articleDraft(article)).rejects.toThrow("Request failed (403): forbidden");
	});

	it("账号检查通过后继续创建草稿", async () => {
		const service = new ZhihuAccountService("test-cookie");
		const internals = service as unknown as {
			request: ReturnType<typeof vi.fn>;
			resolveArticleHtml: ReturnType<typeof vi.fn>;
			resolveTitleImage: ReturnType<typeof vi.fn>;
		};
		internals.request = vi.fn()
			.mockResolvedValueOnce({ uid: "user-1", name: "作者" })
			.mockResolvedValueOnce({ id: "draft-1", title: article.title, content: "<p>正文</p>" });
		internals.resolveArticleHtml = vi.fn().mockResolvedValue("<p>正文</p>");
		internals.resolveTitleImage = vi.fn().mockResolvedValue(undefined);

		await expect(service.articleDraft(article)).resolves.toMatchObject({ id: "draft-1" });
		expect(internals.resolveArticleHtml).toHaveBeenCalledOnce();
		expect(internals.request).toHaveBeenCalledTimes(2);
	});
});

describe("知乎二进制图片上传", () => {
	const imageUrl = "https://pic-private.zhihu.com/image.jpg?auth_key=test-signature";
	const image = new Blob(["image-data"], { type: "image/jpeg" });

	it.each([
		{ name: "复用图片", uploadFile: { state: 1, image_id: "image-1" }, uploads: 0 },
		{ name: "新图片", uploadFile: { state: 0, image_id: "image-1", object_key: "object-1" }, uploads: 1 },
	])("$name时使用知乎返回的原图地址", async ({ uploadFile, uploads }) => {
		const service = new ZhihuAccountService("test-cookie");
		const trace = vi.fn();
		service.setPublishTraceLogger(trace);
		const internals = service as unknown as {
			uploadImageBlobToZhihu(blob: Blob, filename: string): Promise<string>;
			calculateImageMd5: ReturnType<typeof vi.fn>;
			requestImageUploadToken: ReturnType<typeof vi.fn>;
			waitForImageReady: ReturnType<typeof vi.fn>;
			uploadBlobToZhihuOss: ReturnType<typeof vi.fn>;
		};
		internals.calculateImageMd5 = vi.fn().mockResolvedValue("hash");
		internals.requestImageUploadToken = vi.fn().mockResolvedValue({
			upload_file: uploadFile,
			upload_token: { access_id: "id", access_key: "key", access_token: "token" },
		});
		internals.waitForImageReady = vi.fn().mockResolvedValue({
			original_hash: "v2-hash",
			original_src: imageUrl,
		});
		internals.uploadBlobToZhihuOss = vi.fn().mockResolvedValue(undefined);

		await expect(internals.uploadImageBlobToZhihu(image, "image.jpg")).resolves.toBe(imageUrl);
		expect(internals.uploadBlobToZhihuOss).toHaveBeenCalledTimes(uploads);
		expect(JSON.stringify(trace.mock.calls)).not.toContain("test-signature");
	});

	it("不使用知乎图片详情中指向其他域名的地址", async () => {
		const service = new ZhihuAccountService("test-cookie");
		const internals = service as unknown as {
			uploadImageBlobToZhihu(blob: Blob, filename: string): Promise<string>;
			calculateImageMd5: ReturnType<typeof vi.fn>;
			requestImageUploadToken: ReturnType<typeof vi.fn>;
			waitForImageReady: ReturnType<typeof vi.fn>;
		};
		internals.calculateImageMd5 = vi.fn().mockResolvedValue("hash");
		internals.requestImageUploadToken = vi.fn().mockResolvedValue({
			upload_file: { state: 1, image_id: "image-1" },
		});
		internals.waitForImageReady = vi.fn().mockResolvedValue({
			original_hash: "v2-hash",
			original_src: "https://example.com/image.jpg",
		});

		await expect(internals.uploadImageBlobToZhihu(image, "image.jpg"))
			.resolves.toBe("https://pic4.zhimg.com/v2-hash_r.jpg");
	});

	it.each([
		{ name: "获取到可复用图片", refreshed: { upload_file: { state: 1, image_id: "ready-id" } }, expectedId: "ready-id" },
		{ name: "刷新失败", refreshed: null, expectedId: "initial-id" },
	])("新图片上传后$name时检查正确的图片 ID", async ({ refreshed, expectedId }) => {
		const service = new ZhihuAccountService("test-cookie");
		const internals = service as unknown as {
			uploadImageBlobToZhihu(blob: Blob, filename: string): Promise<string>;
			calculateImageMd5: ReturnType<typeof vi.fn>;
			requestImageUploadToken: ReturnType<typeof vi.fn>;
			waitForImageReady: ReturnType<typeof vi.fn>;
			uploadBlobToZhihuOss: ReturnType<typeof vi.fn>;
		};
		internals.calculateImageMd5 = vi.fn().mockResolvedValue("hash");
		internals.requestImageUploadToken = vi.fn().mockResolvedValueOnce({
			upload_file: { state: 0, image_id: "initial-id", object_key: "object-1" },
			upload_token: { access_id: "id", access_key: "key", access_token: "token" },
		});
		if (refreshed) {
			internals.requestImageUploadToken.mockResolvedValueOnce(refreshed);
		} else {
			internals.requestImageUploadToken.mockRejectedValueOnce(new Error("temporary error"));
		}
		internals.waitForImageReady = vi.fn().mockResolvedValue({ original_hash: "hash", original_src: imageUrl });
		internals.uploadBlobToZhihuOss = vi.fn().mockResolvedValue(undefined);

		await expect(internals.uploadImageBlobToZhihu(image, "image.jpg")).resolves.toBe(imageUrl);
		expect(internals.waitForImageReady).toHaveBeenCalledWith(expectedId);
	});
});
