import type { Article, PlatformType } from "@/react-app/types";
import type { ArticlePublication } from "@/react-app/types/publications";
import { isHiddenUiPlatform, isPublishablePlatform, isWechatFamilyPlatform } from "@/shared/platform-settings";

export function isKnownPublishablePlatform(platform: PlatformType): platform is Exclude<PlatformType, ""> {
	return Boolean(platform) && isPublishablePlatform(platform) && !isHiddenUiPlatform(platform);
}

/**
 * Determines whether a publication record means the article was actually published
 * to that platform for article-list filtering.
 *
 * - Regular platforms (`zhihu`, `51cto`, `juejin`, `csdn`, `cnblogs`, `segmentfault`, `website`):
 *   require `status === "published"`. Failed, cancelled, pending, publishing, and URL-less
 *   draft-only attempts are NOT considered published.
 * - WeChat family (`wechat`, `wechat_v2`):
 *   WeChat API only pushes into the Official Account draft box (`draft_created`) and never
 *   transitions to `published`, so `draft_created` counts as delivered.
 */
export function isPublicationCountedForPlatformFilter(
	publication: Pick<ArticlePublication, "platform" | "status">,
): boolean {
	if (publication.status === "published") return true;
	if (publication.status === "draft_created" && isWechatFamilyPlatform(publication.platform)) return true;
	return false;
}

export function buildArticlePlatformCounts(
	articles: Article[],
	publicationHistory: ArticlePublication[],
): Map<Exclude<PlatformType, "">, number> {
	const counts = new Map<Exclude<PlatformType, "">, number>();

	if (publicationHistory.length > 0) {
		const articleIdSet = new Set(articles.map((article) => article.id));
		const seenArticleIdsByPlatform = new Map<Exclude<PlatformType, "">, Set<string>>();

		for (const publication of publicationHistory) {
			if (!articleIdSet.has(publication.articleId)) continue;
			if (!isKnownPublishablePlatform(publication.platform)) continue;
			if (!isPublicationCountedForPlatformFilter(publication)) continue;

			const seen = seenArticleIdsByPlatform.get(publication.platform) ?? new Set<string>();
			seen.add(publication.articleId);
			seenArticleIdsByPlatform.set(publication.platform, seen);
		}

		seenArticleIdsByPlatform.forEach((seen, platform) => {
			counts.set(platform, seen.size);
		});
		return counts;
	}

	for (const article of articles) {
		if (!isKnownPublishablePlatform(article.platform)) continue;
		counts.set(article.platform, (counts.get(article.platform) ?? 0) + 1);
	}

	return counts;
}

export function filterArticlesByPlatforms(
	articles: Article[],
	publicationHistory: ArticlePublication[],
	selectedPlatforms: ReadonlySet<Exclude<PlatformType, "">>,
	publicationsByArticleId?: ReadonlyMap<string, ArticlePublication[]>,
): Article[] {
	if (selectedPlatforms.size === 0) return articles;

	if (publicationHistory.length === 0) {
		return articles.filter(
			(article) => isKnownPublishablePlatform(article.platform) && selectedPlatforms.has(article.platform),
		);
	}

	let lookup = publicationsByArticleId;
	if (!lookup) {
		const map = new Map<string, ArticlePublication[]>();
		for (const publication of publicationHistory) {
			const current = map.get(publication.articleId) ?? [];
			current.push(publication);
			map.set(publication.articleId, current);
		}
		lookup = map;
	}

	return articles.filter((article) => {
		const publications = lookup.get(article.id) ?? [];
		return publications.some(
			(publication) =>
				isKnownPublishablePlatform(publication.platform)
				&& selectedPlatforms.has(publication.platform)
				&& isPublicationCountedForPlatformFilter(publication),
		);
	});
}
