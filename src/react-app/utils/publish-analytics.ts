import type { PlatformAccount } from "@/react-app/api";
import type { AccountStatistics, ArticlePublication } from "@/react-app/types/publications";
import type { PublishablePlatformType } from "@/shared/types";
import {
	PLATFORM_DISPLAY_NAMES,
	VISIBLE_PUBLISHABLE_PLATFORMS,
	isHiddenUiPlatform,
	isPublishablePlatform,
} from "@/shared/platform-settings";
import { isPublicationCountedForPlatformFilter } from "./article-platform-filter";
import { getVerifyStaleDays } from "./account-health";

export const PLATFORM_CHART_COLORS: Record<PublishablePlatformType, string> = {
	juejin: "#0ea5e9",
	zhihu: "#3b82f6",
	wechat: "#10b981",
	wechat_v2: "#059669",
	csdn: "#ef4444",
	cnblogs: "#6366f1",
	segmentfault: "#14b8a6",
	"51cto": "#06b6d4",
	website: "#f97316",
	xiaohongshu: "#f43f5e",
};

export const MAX_VALID_PUBLICATION_DURATION_MS = 2 * 60 * 60 * 1000;

export interface PlatformAnalyticsRow {
	platform: PublishablePlatformType;
	label: string;
	color: string;
	accountCount: number;
	activeAccountCount: number;
	articleCount: number;
	attemptedArticleCount: number;
	published: number;
	drafts: number;
	failed: number;
	totalRuns: number;
	successRate: number;
	avgDurationSec: number;
	totalDurationSec: number;
	totalDurationMin: number;
	timedRuns: number;
}

export interface AccountAnalyticsRow {
	accountId: string;
	accountName: string;
	shortLabel: string;
	platform: PublishablePlatformType;
	platformLabel: string;
	color: string;
	isActive: boolean;
	isVerified: boolean;
	staleDays: number | null;
	articleCount: number;
	attemptedArticleCount: number;
	published: number;
	drafts: number;
	failed: number;
	totalRuns: number;
	successRate: number;
	avgDurationSec: number;
	totalDurationSec: number;
	totalDurationMin: number;
	timedRuns: number;
	lastPublishedAt: number | null;
}

export interface AccountHealthBucket {
	key: "healthy" | "stale" | "unverified" | "inactive";
	label: string;
	count: number;
	color: string;
}

export function formatDurationCompact(seconds: number): string {
	if (!Number.isFinite(seconds) || seconds <= 0) return "0s";
	const rounded = Math.round(seconds);
	if (rounded < 60) return `${rounded}s`;
	const minutes = Math.floor(rounded / 60);
	const remSec = rounded % 60;
	if (minutes < 60) {
		return remSec > 0 ? `${minutes}m ${remSec}s` : `${minutes}m`;
	}
	const hours = Math.floor(minutes / 60);
	const remMin = minutes % 60;
	return remMin > 0 ? `${hours}h ${remMin}m` : `${hours}h`;
}

export function getPublicationDurationMs(publication: Pick<ArticlePublication, "startedAt" | "completedAt">): number | null {
	if (publication.startedAt == null || publication.completedAt == null) return null;
	const delta = publication.completedAt - publication.startedAt;
	if (!Number.isFinite(delta) || delta < 0 || delta > MAX_VALID_PUBLICATION_DURATION_MS) return null;
	return delta;
}

function getPublicationTimestamp(publication: ArticlePublication): number {
	return publication.completedAt || publication.updatedAt || publication.createdAt || publication.startedAt || 0;
}

export function displayWidth(text: string): number {
	let units = 0;
	for (const ch of text) {
		const code = ch.codePointAt(0) ?? 0;
		units += code > 0x7f ? 2 : 1;
	}
	return units;
}

export function truncateByDisplayWidth(text: string, maxUnits: number): string {
	const trimmed = text.trim();
	if (displayWidth(trimmed) <= maxUnits) return trimmed;
	let units = 0;
	let out = "";
	for (const ch of trimmed) {
		const w = (ch.codePointAt(0) ?? 0) > 0x7f ? 2 : 1;
		if (units + w > Math.max(2, maxUnits - 1)) break;
		out += ch;
		units += w;
	}
	return `${out}…`;
}

function buildAccountShortLabel(
	platformLabel: string,
	accountName: string,
	platformAccountCount: number,
): string {
	const cleaned = accountName
		.replace(/\s*@\s*https?:\/\/\S+/gi, "")
		.trim();

	if (!cleaned || cleaned === platformLabel) {
		return truncateByDisplayWidth(platformLabel, 19);
	}

	const startsWithPlatform = cleaned.startsWith(platformLabel) || cleaned.startsWith("微信");
	if (startsWithPlatform) {
		if (platformAccountCount <= 1) {
			return truncateByDisplayWidth(platformLabel, 19);
		}
		const suffix = cleaned.replace(/^微信公众号/, "").trim();
		return truncateByDisplayWidth(suffix ? `${platformLabel}${suffix}` : platformLabel, 19);
	}

	const platformUnits = displayWidth(platformLabel);
	if (platformAccountCount <= 1 && platformUnits >= 12) {
		return truncateByDisplayWidth(platformLabel, 19);
	}

	const remaining = 19 - platformUnits - 1;
	if (remaining < 4) {
		return truncateByDisplayWidth(platformLabel, 19);
	}
	return truncateByDisplayWidth(`${platformLabel}·${truncateByDisplayWidth(cleaned, remaining)}`, 19);
}

export function buildPlatformAnalytics(
	publications: ArticlePublication[],
	accounts: PlatformAccount[],
	options?: { sinceMs?: number },
): PlatformAnalyticsRow[] {
	const sinceMs = options?.sinceMs;
	const filteredPubs = typeof sinceMs === "number"
		? publications.filter((pub) => getPublicationTimestamp(pub) >= sinceMs)
		: publications;

	return VISIBLE_PUBLISHABLE_PLATFORMS.map((platform) => {
		const platformPubs = filteredPubs.filter((pub) => pub.platform === platform);
		const platformAccounts = accounts.filter((account) => account.platform === platform);

		let published = 0;
		let drafts = 0;
		let failed = 0;
		let totalDurationMs = 0;
		let timedRuns = 0;
		const deliveredArticleIds = new Set<string>();
		const attemptedArticleIds = new Set<string>();

		for (const pub of platformPubs) {
			attemptedArticleIds.add(pub.articleId);
			if (pub.status === "published") published += 1;
			else if (pub.status === "draft_created") drafts += 1;
			else if (pub.status === "failed") failed += 1;

			if (isPublicationCountedForPlatformFilter(pub)) {
				deliveredArticleIds.add(pub.articleId);
			}

			const durationMs = getPublicationDurationMs(pub);
			if (durationMs !== null) {
				totalDurationMs += durationMs;
				timedRuns += 1;
			}
		}

		const totalRuns = published + drafts + failed;
		const successRate = totalRuns > 0 ? Math.round(((published + drafts) / totalRuns) * 100) : 0;
		const totalDurationSec = Math.round(totalDurationMs / 1000);
		const avgDurationSec = timedRuns > 0 ? Math.round((totalDurationMs / timedRuns / 1000) * 10) / 10 : 0;

		return {
			platform,
			label: PLATFORM_DISPLAY_NAMES[platform],
			color: PLATFORM_CHART_COLORS[platform],
			accountCount: platformAccounts.length,
			activeAccountCount: platformAccounts.filter((a) => a.isActive).length,
			articleCount: deliveredArticleIds.size,
			attemptedArticleCount: attemptedArticleIds.size,
			published,
			drafts,
			failed,
			totalRuns,
			successRate,
			avgDurationSec,
			totalDurationSec,
			totalDurationMin: Math.round((totalDurationSec / 60) * 10) / 10,
			timedRuns,
		};
	}).sort((a, b) => b.totalRuns - a.totalRuns || b.avgDurationSec - a.avgDurationSec);
}

export function buildAccountAnalytics(
	accounts: PlatformAccount[],
	publications: ArticlePublication[],
	accountStats: AccountStatistics[] = [],
	options?: { sinceMs?: number },
): AccountAnalyticsRow[] {
	const sinceMs = options?.sinceMs;
	const filteredPubs = typeof sinceMs === "number"
		? publications.filter((pub) => getPublicationTimestamp(pub) >= sinceMs)
		: publications;

	const statsByAccountId = new Map(accountStats.map((item) => [item.accountId, item]));
	const pubsByAccountId = new Map<string, ArticlePublication[]>();
	for (const pub of filteredPubs) {
		const list = pubsByAccountId.get(pub.accountId) ?? [];
		list.push(pub);
		pubsByAccountId.set(pub.accountId, list);
	}

	const platformAccountCounts = new Map<PublishablePlatformType, number>();
	for (const account of accounts) {
		if (!isPublishablePlatform(account.platform) || isHiddenUiPlatform(account.platform)) continue;
		platformAccountCounts.set(account.platform, (platformAccountCounts.get(account.platform) ?? 0) + 1);
	}

	const rows: AccountAnalyticsRow[] = [];
	for (const account of accounts) {
		if (!isPublishablePlatform(account.platform) || isHiddenUiPlatform(account.platform)) continue;
		const platform = account.platform;
		const platformLabel = PLATFORM_DISPLAY_NAMES[platform];
		const accountName = account.userName?.trim() || platformLabel;
		const accountPubs = pubsByAccountId.get(account.id) ?? [];
		const fallbackStat = typeof sinceMs === "number" ? undefined : statsByAccountId.get(account.id);

		let published = 0;
		let drafts = 0;
		let failed = 0;
		let totalDurationMs = 0;
		let timedRuns = 0;
		let lastPublishedAt: number | null = fallbackStat?.lastPublishedAt ?? null;
		const deliveredArticleIds = new Set<string>();
		const attemptedArticleIds = new Set<string>();

		for (const pub of accountPubs) {
			attemptedArticleIds.add(pub.articleId);
			if (pub.status === "published") published += 1;
			else if (pub.status === "draft_created") drafts += 1;
			else if (pub.status === "failed") failed += 1;

			if (isPublicationCountedForPlatformFilter(pub)) {
				deliveredArticleIds.add(pub.articleId);
				const ts = getPublicationTimestamp(pub);
				if (ts > 0 && (lastPublishedAt === null || ts > lastPublishedAt)) {
					lastPublishedAt = ts;
				}
			}

			const durationMs = getPublicationDurationMs(pub);
			if (durationMs !== null) {
				totalDurationMs += durationMs;
				timedRuns += 1;
			}
		}

		if (accountPubs.length === 0 && fallbackStat) {
			published = fallbackStat.totalPublished;
			drafts = fallbackStat.totalDrafts;
			failed = fallbackStat.totalFailed;
		}

		const totalRuns = published + drafts + failed;
		const successRate = totalRuns > 0 ? Math.round(((published + drafts) / totalRuns) * 100) : 0;
		const totalDurationSec = Math.round(totalDurationMs / 1000);
		const avgDurationSec = timedRuns > 0 ? Math.round((totalDurationMs / timedRuns / 1000) * 10) / 10 : 0;

		const shortLabel = buildAccountShortLabel(
			platformLabel,
			accountName,
			platformAccountCounts.get(platform) ?? 1,
		);

		rows.push({
			accountId: account.id,
			accountName,
			shortLabel,
			platform,
			platformLabel,
			color: PLATFORM_CHART_COLORS[platform],
			isActive: account.isActive,
			isVerified: account.isVerified,
			staleDays: getVerifyStaleDays(account),
			articleCount: deliveredArticleIds.size,
			attemptedArticleCount: attemptedArticleIds.size,
			published,
			drafts,
			failed,
			totalRuns,
			successRate,
			avgDurationSec,
			totalDurationSec,
			totalDurationMin: Math.round((totalDurationSec / 60) * 10) / 10,
			timedRuns,
			lastPublishedAt,
		});
	}

	return rows.sort((a, b) => b.totalRuns - a.totalRuns || b.successRate - a.successRate);
}

export function buildAccountHealthBreakdown(accounts: PlatformAccount[]): AccountHealthBucket[] {
	let healthy = 0;
	let stale = 0;
	let unverified = 0;
	let inactive = 0;

	for (const account of accounts) {
		if (!account.isActive) {
			inactive += 1;
		} else if (!account.isVerified) {
			unverified += 1;
		} else if (getVerifyStaleDays(account) !== null) {
			stale += 1;
		} else {
			healthy += 1;
		}
	}

	return [
		{ key: "healthy", label: "健康可用", count: healthy, color: "#10b981" },
		{ key: "stale", label: "认证超期", count: stale, color: "#f59e0b" },
		{ key: "unverified", label: "未验证", count: unverified, color: "#ef4444" },
		{ key: "inactive", label: "已停用", count: inactive, color: "#94a3b8" },
	];
}
