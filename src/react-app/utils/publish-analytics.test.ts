import { describe, expect, it } from "vitest";
import type { PlatformAccount } from "@/react-app/api";
import type { ArticlePublication } from "@/react-app/types/publications";
import {
	MAX_VALID_PUBLICATION_DURATION_MS,
	buildAccountAnalytics,
	buildAccountHealthBreakdown,
	buildPlatformAnalytics,
	displayWidth,
	formatDurationCompact,
	getPublicationDurationMs,
	truncateByDisplayWidth,
} from "./publish-analytics";

function makeAccount(overrides: Partial<PlatformAccount> & Pick<PlatformAccount, "id" | "platform">): PlatformAccount {
	return {
		userName: "tester",
		isActive: true,
		isVerified: true,
		lastVerifiedAt: Date.now() - 1000,
		createdAt: 1000,
		updatedAt: 1000,
		...overrides,
	};
}

function makePub(
	overrides: Partial<ArticlePublication> & Pick<ArticlePublication, "id" | "articleId" | "accountId" | "platform" | "status">,
): ArticlePublication {
	return {
		publishType: "full_publish",
		draftId: null,
		publishId: null,
		publishedUrl: null,
		errorMessage: null,
		startedAt: 1_000_000,
		completedAt: 1_060_000,
		createdAt: 1_000_000,
		updatedAt: 1_060_000,
		...overrides,
	};
}

describe("publish-analytics", () => {
	it("formats durations cleanly across seconds, minutes, and hours", () => {
		expect(formatDurationCompact(0)).toBe("0s");
		expect(formatDurationCompact(42)).toBe("42s");
		expect(formatDurationCompact(125)).toBe("2m 5s");
		expect(formatDurationCompact(3660)).toBe("1h 1m");
	});

	it("validates publication duration and ignores negative or extreme outliers", () => {
		expect(getPublicationDurationMs({ startedAt: 1000, completedAt: 5000 })).toBe(4000);
		expect(getPublicationDurationMs({ startedAt: 5000, completedAt: 1000 })).toBeNull();
		expect(getPublicationDurationMs({ startedAt: 0, completedAt: MAX_VALID_PUBLICATION_DURATION_MS + 1 })).toBeNull();
		expect(getPublicationDurationMs({ startedAt: 1000, completedAt: null })).toBeNull();
	});

	it("computes platform analytics with distinct delivered articles, avg/total duration, and sinceMs window", () => {
		const now = Date.now();
		const accounts = [
			makeAccount({ id: "acc-zhihu", platform: "zhihu", userName: "Erpan" }),
			makeAccount({ id: "acc-51cto", platform: "51cto", userName: "erpan51" }),
		];
		const pubs: ArticlePublication[] = [
			makePub({ id: "1", articleId: "a1", accountId: "acc-zhihu", platform: "zhihu", status: "published", startedAt: now - 120_000, completedAt: now - 60_000 }),
			makePub({ id: "2", articleId: "a1", accountId: "acc-zhihu", platform: "zhihu", status: "failed", startedAt: now - 200_000, completedAt: now - 170_000 }),
			// Older than 7 days
			makePub({ id: "3", articleId: "a2", accountId: "acc-zhihu", platform: "zhihu", status: "published", startedAt: now - 10 * 86_400_000, completedAt: now - 10 * 86_400_000 + 90_000, createdAt: now - 10 * 86_400_000, updatedAt: now - 10 * 86_400_000 }),
			makePub({ id: "4", articleId: "a3", accountId: "acc-51cto", platform: "51cto", status: "failed", startedAt: now - 50_000, completedAt: now - 20_000 }),
		];

		const allRows = buildPlatformAnalytics(pubs, accounts);
		const zhihuAll = allRows.find((r) => r.platform === "zhihu")!;
		expect(zhihuAll.articleCount).toBe(2);
		expect(zhihuAll.published).toBe(2);
		expect(zhihuAll.failed).toBe(1);
		expect(zhihuAll.totalDurationSec).toBe(180);
		expect(zhihuAll.avgDurationSec).toBe(60);
		expect(zhihuAll.successRate).toBe(67);

		const ctoAll = allRows.find((r) => r.platform === "51cto")!;
		expect(ctoAll.articleCount).toBe(0);
		expect(ctoAll.attemptedArticleCount).toBe(1);
		expect(ctoAll.failed).toBe(1);

		const recentRows = buildPlatformAnalytics(pubs, accounts, { sinceMs: now - 7 * 86_400_000 });
		const zhihuRecent = recentRows.find((r) => r.platform === "zhihu")!;
		expect(zhihuRecent.articleCount).toBe(1);
		expect(zhihuRecent.totalRuns).toBe(2);
		expect(zhihuRecent.totalDurationSec).toBe(90);
		expect(zhihuRecent.avgDurationSec).toBe(45);
	});

	it("computes account analytics and mutually exclusive health breakdown", () => {
		const now = Date.now();
		const accounts = [
			makeAccount({ id: "a1", platform: "zhihu", userName: "HealthyAcc", isActive: true, isVerified: true, lastVerifiedAt: now - 1000 }),
			makeAccount({ id: "a2", platform: "csdn", userName: "StaleAcc", isActive: true, isVerified: true, lastVerifiedAt: now - 10 * 86_400_000 }),
			makeAccount({ id: "a3", platform: "wechat", userName: "UnverifiedAcc", isActive: true, isVerified: false, lastVerifiedAt: null }),
			makeAccount({ id: "a4", platform: "51cto", userName: "DisabledAcc", isActive: false, isVerified: true }),
		];
		const pubs: ArticlePublication[] = [
			makePub({ id: "p1", articleId: "art1", accountId: "a1", platform: "zhihu", status: "published", startedAt: now - 40_000, completedAt: now - 10_000 }),
			makePub({ id: "p2", articleId: "art1", accountId: "a3", platform: "wechat", status: "draft_created", startedAt: now - 25_000, completedAt: now - 5_000 }),
		];

		const accountRows = buildAccountAnalytics(accounts, pubs);
		expect(accountRows).toHaveLength(4);
		const a1 = accountRows.find((r) => r.accountId === "a1")!;
		expect(a1.articleCount).toBe(1);
		expect(a1.avgDurationSec).toBe(30);
		expect(a1.successRate).toBe(100);

		const a3 = accountRows.find((r) => r.accountId === "a3")!;
		expect(a3.articleCount).toBe(1);
		expect(a3.drafts).toBe(1);

		const health = buildAccountHealthBreakdown(accounts);
		expect(health.map((b) => [b.key, b.count])).toEqual([
			["healthy", 1],
			["stale", 1],
			["unverified", 1],
			["inactive", 1],
		]);
	});

	it("keeps account shortLabels within display width budget to prevent chart YAxis clipping", () => {
		const accounts = [
			makeAccount({ id: "w1", platform: "wechat_v2", userName: "微信公众号(wx17a5eee31cf8394c)" }),
			makeAccount({ id: "web1", platform: "website", userName: "ErpanOmer @ https://erpanomer.nurverse.com" }),
			makeAccount({ id: "sf1", platform: "segmentfault", userName: "erpanomer" }),
			makeAccount({ id: "c1", platform: "csdn", userName: "前端技术官超级无敌长名称" }),
		];
		const rows = buildAccountAnalytics(accounts, []);
		for (const row of rows) {
			expect(displayWidth(row.shortLabel)).toBeLessThanOrEqual(20);
		}
		expect(rows.find((r) => r.accountId === "w1")?.shortLabel).toBe("公众号V2");
		expect(rows.find((r) => r.accountId === "sf1")?.shortLabel).toBe("SegmentFault");
		expect(truncateByDisplayWidth("中文测试超长标题", 10)).toBe("中文测试…");
	});
});
