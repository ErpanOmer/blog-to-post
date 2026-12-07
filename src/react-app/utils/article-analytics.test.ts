import { describe, expect, it } from "vitest";
import type { Article } from "@/react-app/types";
import type { ArticlePublication } from "@/react-app/types/publications";
import { buildArticleAnalytics, formatWordCountCompact } from "./article-analytics";

function makeArticle(overrides: Partial<Article> & Pick<Article, "id">): Article {
	return {
		title: `Title ${overrides.id}`,
		content: "这是一篇关于 TypeScript 和 React 的技术文章",
		platform: "",
		status: "draft",
		tags: ["React", "TypeScript"],
		createdAt: Date.parse("2026-11-15T00:00:00Z"),
		updatedAt: Date.parse("2026-11-15T00:00:00Z"),
		...overrides,
	};
}

function makePub(
	overrides: Partial<ArticlePublication> & Pick<ArticlePublication, "id" | "articleId" | "platform" | "status">,
): ArticlePublication {
	return {
		accountId: "acc-1",
		publishType: "full_publish",
		draftId: null,
		publishId: null,
		publishedUrl: null,
		errorMessage: null,
		startedAt: 1000,
		completedAt: 2000,
		createdAt: 1000,
		updatedAt: 2000,
		...overrides,
	};
}

describe("article-analytics", () => {
	it("computes coverage rate, excludes failed publications, and classifies distribution depth", () => {
		const now = Date.parse("2026-12-07T00:00:00Z");
		const articles: Article[] = [
			makeArticle({ id: "a1", createdAt: Date.parse("2026-12-01T00:00:00Z"), tags: ["React", "前端"] }),
			makeArticle({ id: "a2", createdAt: Date.parse("2026-10-10T00:00:00Z"), tags: ["React", "Node.js"] }),
			makeArticle({ id: "a3", createdAt: Date.parse("2026-12-05T00:00:00Z"), tags: ["AI"] }),
		];
		const publications: ArticlePublication[] = [
			makePub({ id: "p1", articleId: "a1", platform: "zhihu", status: "published" }),
			makePub({ id: "p2", articleId: "a1", platform: "csdn", status: "published" }),
			makePub({ id: "p3", articleId: "a1", platform: "cnblogs", status: "published" }),
			makePub({ id: "p4", articleId: "a1", platform: "wechat_v2", status: "draft_created" }),
			// Failed only on a2 -> a2 should remain unpublished!
			makePub({ id: "p5", articleId: "a2", platform: "zhihu", status: "failed" }),
			makePub({ id: "p6", articleId: "a2", platform: "51cto", status: "failed" }),
			// a3 published to 1 platform
			makePub({ id: "p7", articleId: "a3", platform: "51cto", status: "published" }),
		];

		const summary = buildArticleAnalytics(articles, publications, now);
		expect(summary.totalArticles).toBe(3);
		expect(summary.publishedArticles).toBe(2);
		expect(summary.unpublishedArticles).toBe(1);
		expect(summary.coverageRate).toBe(67);
		expect(summary.recent30dArticles).toBe(2);
		expect(summary.avgPlatformsPerPublished).toBe(2.5);
		expect(summary.maxPlatformsOnSingleArticle).toBe(4);

		// Platform coverage excludes failed rows
		expect(summary.platformCoverage.find((p) => p.platform === "zhihu")?.articleCount).toBe(1);
		expect(summary.platformCoverage.find((p) => p.platform === "51cto")?.articleCount).toBe(1);
		expect(summary.platformCoverage.find((p) => p.platform === "wechat_v2")?.articleCount).toBe(1);

		// Depth buckets: a2 -> none, a3 -> low (1), a1 -> medium (4), high -> 0
		expect(summary.distributionDepth.map((b) => [b.key, b.count])).toEqual([
			["none", 1],
			["low", 1],
			["medium", 1],
			["high", 0],
		]);

		// Top tags: React (2) first
		expect(summary.topTags[0]).toMatchObject({ tag: "React", count: 2 });
		expect(formatWordCountCompact(12500)).toBe("1.3 万字");
		expect(formatWordCountCompact(850)).toBe("850 字");
	});
});
