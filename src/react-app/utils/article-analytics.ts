import type { Article } from "@/react-app/types";
import type { ArticlePublication } from "@/react-app/types/publications";
import type { PublishablePlatformType } from "@/shared/types";
import { PLATFORM_DISPLAY_NAMES, VISIBLE_PUBLISHABLE_PLATFORMS } from "@/shared/platform-settings";
import {
	buildArticlePlatformCounts,
	isKnownPublishablePlatform,
	isPublicationCountedForPlatformFilter,
} from "./article-platform-filter";
import { PLATFORM_CHART_COLORS, truncateByDisplayWidth } from "./publish-analytics";

export interface ArticlePlatformCoverageRow {
	platform: PublishablePlatformType;
	label: string;
	color: string;
	articleCount: number;
	coverageRate: number;
}

export interface ArticleCreationPoint {
	key: string;
	label: string;
	count: number;
	wordsK: number;
}

export interface ArticleDistributionDepthBucket {
	key: "none" | "low" | "medium" | "high";
	label: string;
	count: number;
	color: string;
}

export interface ArticleTagCount {
	tag: string;
	shortTag: string;
	count: number;
}

export interface ArticleAnalyticsSummary {
	totalArticles: number;
	publishedArticles: number;
	unpublishedArticles: number;
	coverageRate: number;
	recent30dArticles: number;
	totalWords: number;
	avgWords: number;
	avgPlatformsPerPublished: number;
	maxPlatformsOnSingleArticle: number;
	platformCoverage: ArticlePlatformCoverageRow[];
	creationTrend: ArticleCreationPoint[];
	distributionDepth: ArticleDistributionDepthBucket[];
	topTags: ArticleTagCount[];
}

function estimateWordCount(content?: string | null): number {
	if (!content) return 0;
	const stripped = content
		.replace(/```[\s\S]*?```/g, " ")
		.replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
		.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/<[^>]+>/g, " ")
		.replace(/[#>*`~_-]/g, " ")
		.trim();
	if (!stripped) return 0;
	const cjkMatches = stripped.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) ?? [];
	const latinWords = stripped
		.replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, " ")
		.split(/\s+/)
		.filter((token) => /[a-zA-Z0-9]/.test(token));
	return cjkMatches.length + latinWords.length;
}

export function formatWordCountCompact(words: number): string {
	if (!Number.isFinite(words) || words <= 0) return "0 字";
	if (words >= 10000) return `${(words / 10000).toFixed(1)} 万字`;
	return `${words.toLocaleString("zh-CN")} 字`;
}

function monthKey(timestamp: number): string {
	const d = new Date(timestamp);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function weekKey(timestamp: number): { key: string; label: string } {
	const d = new Date(timestamp);
	const day = d.getDay() || 7;
	d.setHours(0, 0, 0, 0);
	d.setDate(d.getDate() - (day - 1));
	const y = d.getFullYear();
	const m = String(d.getMonth() + 1).padStart(2, "0");
	const dd = String(d.getDate()).padStart(2, "0");
	return { key: `${y}-${m}-${dd}`, label: `${m}/${dd}` };
}

export function buildArticleAnalytics(
	articles: Article[],
	publications: ArticlePublication[],
	now = Date.now(),
): ArticleAnalyticsSummary {
	const totalArticles = articles.length;
	const thirtyDaysAgo = now - 30 * 24 * 60 * 60 * 1000;

	const platformsByArticleId = new Map<string, Set<PublishablePlatformType>>();
	const articleIdSet = new Set(articles.map((article) => article.id));

	if (publications.length > 0) {
		for (const pub of publications) {
			if (!articleIdSet.has(pub.articleId)) continue;
			if (!isKnownPublishablePlatform(pub.platform)) continue;
			if (!isPublicationCountedForPlatformFilter(pub)) continue;
			const set = platformsByArticleId.get(pub.articleId) ?? new Set<PublishablePlatformType>();
			set.add(pub.platform);
			platformsByArticleId.set(pub.articleId, set);
		}
	} else {
		for (const article of articles) {
			if (!isKnownPublishablePlatform(article.platform)) continue;
			platformsByArticleId.set(article.id, new Set([article.platform]));
		}
	}

	let publishedArticles = 0;
	let totalPlatformHitsOnPublished = 0;
	let maxPlatformsOnSingleArticle = 0;
	let recent30dArticles = 0;
	let totalWords = 0;
	let depthNone = 0;
	let depthLow = 0;
	let depthMedium = 0;
	let depthHigh = 0;
	const tagCounter = new Map<string, number>();

	for (const article of articles) {
		if (article.createdAt >= thirtyDaysAgo) recent30dArticles += 1;
		totalWords += estimateWordCount(article.content);

		const platformCount = platformsByArticleId.get(article.id)?.size ?? 0;
		if (platformCount > 0) {
			publishedArticles += 1;
			totalPlatformHitsOnPublished += platformCount;
			if (platformCount > maxPlatformsOnSingleArticle) {
				maxPlatformsOnSingleArticle = platformCount;
			}
		}

		if (platformCount === 0) depthNone += 1;
		else if (platformCount <= 2) depthLow += 1;
		else if (platformCount <= 5) depthMedium += 1;
		else depthHigh += 1;

		if (Array.isArray(article.tags)) {
			const uniqueTags = new Set(article.tags.map((t) => t.trim()).filter(Boolean));
			uniqueTags.forEach((tag) => {
				tagCounter.set(tag, (tagCounter.get(tag) ?? 0) + 1);
			});
		}
	}

	const unpublishedArticles = Math.max(0, totalArticles - publishedArticles);
	const coverageRate = totalArticles > 0 ? Math.round((publishedArticles / totalArticles) * 100) : 0;
	const avgWords = totalArticles > 0 ? Math.round(totalWords / totalArticles) : 0;
	const avgPlatformsPerPublished = publishedArticles > 0
		? Math.round((totalPlatformHitsOnPublished / publishedArticles) * 10) / 10
		: 0;

	const platformCounts = buildArticlePlatformCounts(articles, publications);
	const platformCoverage: ArticlePlatformCoverageRow[] = VISIBLE_PUBLISHABLE_PLATFORMS
		.map((platform) => {
			const count = platformCounts.get(platform) ?? 0;
			return {
				platform,
				label: PLATFORM_DISPLAY_NAMES[platform],
				color: PLATFORM_CHART_COLORS[platform],
				articleCount: count,
				coverageRate: totalArticles > 0 ? Math.round((count / totalArticles) * 100) : 0,
			};
		})
		.filter((item) => item.articleCount > 0)
		.sort((a, b) => b.articleCount - a.articleCount);

	// Creation trend: group by week if all articles fall within 45 days, otherwise by month (last 8 buckets).
	const timestamps = articles.map((a) => a.createdAt).filter((ts) => Number.isFinite(ts) && ts > 0);
	const spanMs = timestamps.length > 1 ? Math.max(...timestamps) - Math.min(...timestamps) : 0;
	const useWeekly = spanMs <= 45 * 24 * 60 * 60 * 1000;

	const trendMap = new Map<string, { label: string; count: number; words: number }>();
	for (const article of articles) {
		if (!Number.isFinite(article.createdAt) || article.createdAt <= 0) continue;
		const bucket = useWeekly
			? weekKey(article.createdAt)
			: { key: monthKey(article.createdAt), label: monthKey(article.createdAt).slice(2) };
		const existing = trendMap.get(bucket.key) ?? { label: bucket.label, count: 0, words: 0 };
		existing.count += 1;
		existing.words += estimateWordCount(article.content);
		trendMap.set(bucket.key, existing);
	}

	const creationTrend: ArticleCreationPoint[] = [...trendMap.entries()]
		.sort(([a], [b]) => a.localeCompare(b))
		.slice(-8)
		.map(([key, value]) => ({
			key,
			label: value.label,
			count: value.count,
			wordsK: Math.round((value.words / 1000) * 10) / 10,
		}));

	const distributionDepth: ArticleDistributionDepthBucket[] = [
		{ key: "none", label: "未分发", count: depthNone, color: "#94a3b8" },
		{ key: "low", label: "1-2 平台", count: depthLow, color: "#f59e0b" },
		{ key: "medium", label: "3-5 平台", count: depthMedium, color: "#0ea5e9" },
		{ key: "high", label: "6+ 平台", count: depthHigh, color: "#10b981" },
	];

	const topTags: ArticleTagCount[] = [...tagCounter.entries()]
		.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-CN"))
		.slice(0, 10)
		.map(([tag, count]) => ({
			tag,
			shortTag: truncateByDisplayWidth(tag, 14),
			count,
		}));

	return {
		totalArticles,
		publishedArticles,
		unpublishedArticles,
		coverageRate,
		recent30dArticles,
		totalWords,
		avgWords,
		avgPlatformsPerPublished,
		maxPlatformsOnSingleArticle,
		platformCoverage,
		creationTrend,
		distributionDepth,
		topTags,
	};
}
