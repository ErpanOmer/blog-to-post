import { describe, expect, it } from "vitest";
import type { Article } from "@/react-app/types";
import type { ArticlePublication } from "@/react-app/types/publications";
import {
	PUBLISHABLE_PLATFORMS,
	VISIBLE_PUBLISHABLE_PLATFORMS,
	isHiddenUiPlatform,
} from "@/shared/platform-settings";
import {
	buildArticlePlatformCounts,
	filterArticlesByPlatforms,
	isKnownPublishablePlatform,
	isPublicationCountedForPlatformFilter,
} from "./article-platform-filter";

function makeArticle(id: string, platform: Article["platform"] = ""): Article {
	return {
		id,
		title: `Article ${id}`,
		content: "body",
		platform,
		status: "draft",
		createdAt: 1000,
		updatedAt: 1000,
	};
}

function makePublication(
	overrides: Partial<ArticlePublication> & Pick<ArticlePublication, "id" | "articleId" | "platform" | "status">,
): ArticlePublication {
	return {
		accountId: "acc-1",
		publishType: "full_publish",
		draftId: null,
		publishId: null,
		publishedUrl: overrides.status === "published" ? `https://example.com/${overrides.id}` : null,
		errorMessage: overrides.status === "failed" ? "boom" : null,
		startedAt: 1000,
		completedAt: 2000,
		createdAt: 1000,
		updatedAt: 2000,
		...overrides,
	};
}

describe("article-platform-filter", () => {
	it("excludes failed, pending, cancelled, publishing, and non-wechat draft_created records", () => {
		expect(isPublicationCountedForPlatformFilter({ platform: "zhihu", status: "published" })).toBe(true);
		expect(isPublicationCountedForPlatformFilter({ platform: "51cto", status: "published" })).toBe(true);
		expect(isPublicationCountedForPlatformFilter({ platform: "zhihu", status: "failed" })).toBe(false);
		expect(isPublicationCountedForPlatformFilter({ platform: "51cto", status: "failed" })).toBe(false);
		expect(isPublicationCountedForPlatformFilter({ platform: "zhihu", status: "pending" })).toBe(false);
		expect(isPublicationCountedForPlatformFilter({ platform: "zhihu", status: "cancelled" })).toBe(false);
		expect(isPublicationCountedForPlatformFilter({ platform: "zhihu", status: "publishing" })).toBe(false);
		expect(isPublicationCountedForPlatformFilter({ platform: "zhihu", status: "draft_created" })).toBe(false);
		expect(isPublicationCountedForPlatformFilter({ platform: "51cto", status: "draft_created" })).toBe(false);
	});

	it("counts draft_created for wechat and wechat_v2 while excluding failed", () => {
		expect(isPublicationCountedForPlatformFilter({ platform: "wechat", status: "draft_created" })).toBe(true);
		expect(isPublicationCountedForPlatformFilter({ platform: "wechat_v2", status: "draft_created" })).toBe(true);
		expect(isPublicationCountedForPlatformFilter({ platform: "wechat", status: "failed" })).toBe(false);
		expect(isPublicationCountedForPlatformFilter({ platform: "wechat_v2", status: "failed" })).toBe(false);
	});

	it("filters zhihu and 51cto accurately without leaking failed-only or draft-only articles", () => {
		const articles = [
			makeArticle("a1"), // zhihu published + failed retry; 51cto failed only
			makeArticle("a2"), // zhihu failed only; 51cto published
			makeArticle("a3"), // zhihu draft_created only; wechat_v2 draft_created
			makeArticle("a4"), // zhihu pending only; wechat failed only
		];

		const history: ArticlePublication[] = [
			makePublication({ id: "p1", articleId: "a1", platform: "zhihu", status: "failed" }),
			makePublication({ id: "p2", articleId: "a1", platform: "zhihu", status: "published" }),
			makePublication({ id: "p3", articleId: "a1", platform: "51cto", status: "failed" }),
			makePublication({ id: "p4", articleId: "a2", platform: "zhihu", status: "failed" }),
			makePublication({ id: "p5", articleId: "a2", platform: "51cto", status: "published" }),
			makePublication({ id: "p6", articleId: "a3", platform: "zhihu", status: "draft_created" }),
			makePublication({ id: "p7", articleId: "a3", platform: "wechat_v2", status: "draft_created" }),
			makePublication({ id: "p8", articleId: "a4", platform: "zhihu", status: "pending" }),
			makePublication({ id: "p9", articleId: "a4", platform: "wechat", status: "failed" }),
			// Orphan publication whose article was deleted
			makePublication({ id: "p10", articleId: "deleted-art", platform: "zhihu", status: "published" }),
		];

		const counts = buildArticlePlatformCounts(articles, history);
		expect(counts.get("zhihu")).toBe(1);
		expect(counts.get("51cto")).toBe(1);
		expect(counts.get("wechat_v2")).toBe(1);
		expect(counts.get("wechat")).toBeUndefined();

		const zhihuFiltered = filterArticlesByPlatforms(articles, history, new Set(["zhihu"]));
		expect(zhihuFiltered.map((a) => a.id)).toEqual(["a1"]);

		const ctoFiltered = filterArticlesByPlatforms(articles, history, new Set(["51cto"]));
		expect(ctoFiltered.map((a) => a.id)).toEqual(["a2"]);

		const wechatV2Filtered = filterArticlesByPlatforms(articles, history, new Set(["wechat_v2"]));
		expect(wechatV2Filtered.map((a) => a.id)).toEqual(["a3"]);

		const multiFiltered = filterArticlesByPlatforms(articles, history, new Set(["zhihu", "51cto"]));
		expect(multiFiltered.map((a) => a.id)).toEqual(["a1", "a2"]);
	});

	it("hides xiaohongshu from frontend platform lists and counts while preserving backend platform support", () => {
		expect(PUBLISHABLE_PLATFORMS).toContain("xiaohongshu");
		expect(VISIBLE_PUBLISHABLE_PLATFORMS).not.toContain("xiaohongshu");
		expect(isHiddenUiPlatform("xiaohongshu")).toBe(true);
		expect(isHiddenUiPlatform("zhihu")).toBe(false);
		expect(isKnownPublishablePlatform("xiaohongshu")).toBe(false);
		expect(isKnownPublishablePlatform("zhihu")).toBe(true);

		const articles = [makeArticle("a1")];
		const history: ArticlePublication[] = [
			makePublication({ id: "p-xhs", articleId: "a1", platform: "xiaohongshu", status: "published" }),
		];
		const counts = buildArticlePlatformCounts(articles, history);
		expect(counts.get("xiaohongshu")).toBeUndefined();
	});
});
