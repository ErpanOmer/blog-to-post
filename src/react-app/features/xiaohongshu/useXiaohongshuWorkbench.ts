import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
	deleteXiaohongshuPack,
	getXiaohongshuPack,
	saveXiaohongshuPack,
} from "@/react-app/api";
import type { Article } from "@/react-app/types";
import type {
	XiaohongshuCardFontSize,
	XiaohongshuCardPack,
	XiaohongshuCardThemeId,
} from "@/shared/types";
import {
	XIAOHONGSHU_MAX_TITLE_LENGTH,
	countXiaohongshuTitleChars,
	shortenXiaohongshuTitle,
	stripImagesFromMarkdown,
} from "@/shared/xiaohongshu-title";
import { downloadCardDataUrl, exportSlideElementToJpeg } from "./md2card/exporter";
import { extractImageUrlsFromBlocks, useCardImageDimensions } from "./md2card/images";
import { paginateMarkdownToSlides } from "./md2card/paginator";
import { parseMarkdownToBlocks } from "./md2card/parser";
import { resolveCardTheme } from "./md2card/themes";
import type { CardSlide, CardTheme, ImageDimensionsMap } from "./md2card/types";

function trimChars(text: string, max: number): string {
	return Array.from(text.trim()).slice(0, max).join("");
}

export function buildArticleBookMarkdown(article: Article | null): string {
	if (!article) return "";
	const content = (article.content ?? "").replace(/\r\n/g, "\n").trim();
	if (/^#\s+/m.test(content)) return content;
	const parts = [`# ${article.title?.trim() || "技术干货笔记"}`];
	if (content) {
		parts.push(content);
	}
	return parts.join("\n\n");
}

export function buildArticleCaptionBody(article: Article | null): string {
	if (!article) return "";
	const summary = article.summary?.trim() ?? "";
	if (summary) return trimChars(summary, 900);
	const stripped = stripImagesFromMarkdown(article.content ?? "")
		.replace(/```[\s\S]*?```/g, "")
		.replace(/[#*_`>~]/g, "")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	return trimChars(stripped || article.title || "", 850);
}

export function buildArticleDefaultTitle(article: Article | null): string {
	const raw = article?.title?.trim() ?? "";
	return raw ? shortenXiaohongshuTitle(raw, XIAOHONGSHU_MAX_TITLE_LENGTH) : "";
}

export interface UseXiaohongshuWorkbenchOptions {
	article: Article | null;
	enabled?: boolean;
	onEnsureSaved?: () => Promise<Article | null>;
	onPackSaved?: (pack: XiaohongshuCardPack | null) => void;
}

export interface XiaohongshuWorkbenchController {
	title: string;
	setTitle: (next: string) => void;
	autoShortenTitle: () => void;
	body: string;
	setBody: (next: string) => void;
	tags: string[];
	setTags: (next: string[]) => void;
	cardMarkdown: string;
	setCardMarkdown: (next: string) => void;
	syncWithArticle: boolean;
	resyncFromArticle: () => void;
	themeId: XiaohongshuCardThemeId;
	setThemeId: (next: XiaohongshuCardThemeId) => void;
	fontSize: XiaohongshuCardFontSize;
	setFontSize: (next: XiaohongshuCardFontSize) => void;
	theme: CardTheme;
	slides: CardSlide[];
	imageDimensions: ImageDimensionsMap;
	imagesLoadingCount: number;
	imagesFailedCount: number;
	titleLength: number;
	bodyLength: number;
	markdownLength: number;
	savedPack: XiaohongshuCardPack | null;
	loadingPack: boolean;
	exporting: boolean;
	exportProgress: string;
	deleting: boolean;
	downloadAll: (exportNodes: Array<HTMLDivElement | null>) => Promise<void>;
	renderAndSave: (exportNodes: Array<HTMLDivElement | null>) => Promise<XiaohongshuCardPack | null>;
	deletePack: () => Promise<void>;
}

export function useXiaohongshuWorkbench({
	article,
	enabled = true,
	onEnsureSaved,
	onPackSaved,
}: UseXiaohongshuWorkbenchOptions): XiaohongshuWorkbenchController {
	const [title, setTitleState] = useState("");
	const [body, setBodyState] = useState("");
	const [tags, setTagsState] = useState<string[]>([]);
	const [cardMarkdown, setCardMarkdownState] = useState("");
	const [themeId, setThemeId] = useState<XiaohongshuCardThemeId>("editorial");
	const [fontSize, setFontSize] = useState<XiaohongshuCardFontSize>("md");
	const [syncWithArticle, setSyncWithArticle] = useState(true);
	const [savedPack, setSavedPack] = useState<XiaohongshuCardPack | null>(null);
	const [loadingPack, setLoadingPack] = useState(false);
	const [exporting, setExporting] = useState(false);
	const [exportProgress, setExportProgress] = useState("");
	const [deleting, setDeleting] = useState(false);

	const isTitleCustomRef = useRef(false);
	const isBodyCustomRef = useRef(false);
	const isTagsCustomRef = useRef(false);
	const loadedArticleIdRef = useRef<string | null>(null);

	const articleId = article?.id ?? "";
	const articleTitle = article?.title ?? "";
	const articleContent = article?.content ?? "";
	const articleSummary = article?.summary ?? "";
	const articleTagsKey = (article?.tags ?? []).join("\u0000");

	// Load persisted Xiaohongshu pack when switching to a different article (or opening enabled workbench).
	useEffect(() => {
		if (!enabled || !article) return;
		if (loadedArticleIdRef.current === articleId) return;

		let cancelled = false;
		const loadPack = async () => {
			setLoadingPack(true);
			isTitleCustomRef.current = false;
			isBodyCustomRef.current = false;
			isTagsCustomRef.current = false;
			setSyncWithArticle(true);

			try {
				const existing = articleId
					? await getXiaohongshuPack(articleId).catch(() => null)
					: null;
				if (cancelled) return;
				loadedArticleIdRef.current = articleId;

				const freshMarkdown = buildArticleBookMarkdown(article);
				const defaultTitle = buildArticleDefaultTitle(article);
				const defaultBody = buildArticleCaptionBody(article);
				const defaultTags = (article.tags ?? []).slice(0, 5);

				if (existing) {
					setSavedPack(existing);
					setThemeId(existing.themeId);
					setFontSize(existing.fontSize ?? "md");
					if (existing.title.trim()) {
						setTitleState(existing.title);
						isTitleCustomRef.current = existing.title.trim() !== defaultTitle;
					} else {
						setTitleState(defaultTitle);
					}
					if (existing.body.trim()) {
						setBodyState(existing.body);
						isBodyCustomRef.current = existing.body.trim() !== defaultBody;
					} else {
						setBodyState(defaultBody);
					}
					if (existing.tags.length > 0) {
						setTagsState(existing.tags);
						isTagsCustomRef.current = existing.tags.join("\u0000") !== defaultTags.join("\u0000");
					} else {
						setTagsState(defaultTags);
					}
					// Always start synced 1:1 with the live article content (including images).
					setCardMarkdownState(freshMarkdown);
				} else {
					setSavedPack(null);
					setThemeId("editorial");
					setFontSize("md");
					setTitleState(defaultTitle);
					setBodyState(defaultBody);
					setTagsState(defaultTags);
					setCardMarkdownState(freshMarkdown);
				}
			} finally {
				if (!cancelled) setLoadingPack(false);
			}
		};

		void loadPack();
		return () => {
			cancelled = true;
		};
		// Intentionally keyed on articleId + enabled so typing doesn't re-fetch pack.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [articleId, enabled]);

	// Reset loaded tracker if workbench is disabled (e.g. standalone dialog closed).
	useEffect(() => {
		if (!enabled) {
			loadedArticleIdRef.current = null;
		}
	}, [enabled]);

	// Real-time debounced sync from Article Editor edits into the Xiaohongshu workbench.
	useEffect(() => {
		if (!enabled || !article) return;
		const timer = setTimeout(() => {
			if (syncWithArticle) {
				setCardMarkdownState(buildArticleBookMarkdown(article));
			}
			if (!isTitleCustomRef.current) {
				setTitleState(buildArticleDefaultTitle(article));
			}
			if (!isBodyCustomRef.current) {
				setBodyState(buildArticleCaptionBody(article));
			}
			if (!isTagsCustomRef.current) {
				setTagsState((article.tags ?? []).slice(0, 5));
			}
		}, 180);

		return () => clearTimeout(timer);
	}, [
		article,
		articleContent,
		articleSummary,
		articleTagsKey,
		articleTitle,
		enabled,
		syncWithArticle,
	]);

	const setTitle = useCallback((next: string) => {
		isTitleCustomRef.current = true;
		setTitleState(next);
	}, []);

	const autoShortenTitle = useCallback(() => {
		const source = title.trim() || article?.title?.trim() || "";
		if (!source) return;
		isTitleCustomRef.current = true;
		setTitleState(shortenXiaohongshuTitle(source, XIAOHONGSHU_MAX_TITLE_LENGTH));
	}, [article?.title, title]);

	const setBody = useCallback((next: string) => {
		isBodyCustomRef.current = true;
		setBodyState(next);
	}, []);

	const setTags = useCallback((next: string[]) => {
		isTagsCustomRef.current = true;
		setTagsState(next);
	}, []);

	const setCardMarkdown = useCallback((next: string) => {
		setSyncWithArticle(false);
		setCardMarkdownState(next);
	}, []);

	const resyncFromArticle = useCallback(() => {
		if (!article) return;
		setSyncWithArticle(true);
		setCardMarkdownState(buildArticleBookMarkdown(article));
		isTitleCustomRef.current = false;
		setTitleState(buildArticleDefaultTitle(article));
		isBodyCustomRef.current = false;
		setBodyState(buildArticleCaptionBody(article));
		isTagsCustomRef.current = false;
		setTagsState((article.tags ?? []).slice(0, 5));
		toast.success("已恢复 1:1 实时同步文章内容");
	}, [article]);

	const parsedBlocks = useMemo(
		() => parseMarkdownToBlocks(cardMarkdown, article?.title || "技术干货笔记"),
		[article?.title, cardMarkdown],
	);

	const imageUrls = useMemo(
		() => extractImageUrlsFromBlocks(parsedBlocks.blocks),
		[parsedBlocks.blocks],
	);

	const {
		dimensions: imageDimensions,
		loadingCount: imagesLoadingCount,
		failedCount: imagesFailedCount,
	} = useCardImageDimensions(enabled ? imageUrls : []);

	const theme = useMemo(
		() => resolveCardTheme(themeId, fontSize),
		[fontSize, themeId],
	);

	const slides = useMemo(
		() => paginateMarkdownToSlides(cardMarkdown, theme, {
			coverTitle: title.trim() || undefined,
			fallbackTitle: article?.title || "技术干货笔记",
			imageDimensions,
		}),
		[article?.title, cardMarkdown, imageDimensions, theme, title],
	);

	const titleLength = countXiaohongshuTitleChars(title);
	const bodyLength = Array.from(body.trim()).length;
	const markdownLength = Array.from(cardMarkdown.trim()).length;

	const renderAllSlidesToJpeg = useCallback(
		async (exportNodes: Array<HTMLDivElement | null>): Promise<string[]> => {
			const dataUrls: string[] = [];
			for (let i = 0; i < slides.length; i++) {
				setExportProgress(`正在渲染第 ${i + 1} / ${slides.length} 页 3:4 图卡...`);
				const node = exportNodes[i];
				if (!node) {
					throw new Error(`第 ${i + 1} 页渲染节点未就绪，请稍后重试`);
				}
				const dataUrl = await exportSlideElementToJpeg(node);
				dataUrls.push(dataUrl);
			}
			return dataUrls;
		},
		[slides.length],
	);

	const downloadAll = useCallback(
		async (exportNodes: Array<HTMLDivElement | null>) => {
			if (exporting || slides.length === 0) return;
			setExporting(true);
			try {
				const dataUrls = await renderAllSlidesToJpeg(exportNodes);
				dataUrls.forEach((url, idx) => {
					downloadCardDataUrl(url, `xhs-book-${idx + 1}.jpg`);
				});
				toast.success(`已导出 ${dataUrls.length} 张 3:4 书页图卡`);
			} catch (error) {
				toast.error(error instanceof Error ? error.message : "导出图卡失败");
			} finally {
				setExporting(false);
				setExportProgress("");
			}
		},
		[exporting, renderAllSlidesToJpeg, slides.length],
	);

	const renderAndSave = useCallback(
		async (exportNodes: Array<HTMLDivElement | null>): Promise<XiaohongshuCardPack | null> => {
			if (!article || exporting) return null;
			const resolvedTitle = title.trim() || buildArticleDefaultTitle(article);
			if (!resolvedTitle) {
				toast.error("请先填写小红书标题（≤ 20 字）");
				return null;
			}
			if (countXiaohongshuTitleChars(resolvedTitle) > XIAOHONGSHU_MAX_TITLE_LENGTH) {
				toast.error("小红书标题不能超过 20 字，请精简后再保存");
				return null;
			}

			setExporting(true);
			try {
				let targetArticle = article;
				if (onEnsureSaved) {
					setExportProgress("正在保存文章草稿...");
					const saved = await onEnsureSaved();
					if (saved) targetArticle = saved;
				}
				if (!targetArticle.id) {
					throw new Error("请先保存文章草稿，再保存小红书 3:4 图卡素材");
				}

				const cardImagesBase64 = await renderAllSlidesToJpeg(exportNodes);
				setExportProgress(`正在保存 ${cardImagesBase64.length} 张 3:4 图卡素材...`);
				const pack = await saveXiaohongshuPack(targetArticle.id, {
					title: resolvedTitle,
					body: body.trim(),
					tags,
					cardMarkdown,
					themeId,
					fontSize,
					sourceMode: "md2card",
					cardImagesBase64,
				});
				setSavedPack(pack);
				onPackSaved?.(pack);
				toast.success(`已保存 ${pack.cardCount} 张小红书 3:4 图卡，发布时将自动使用`);
				return pack;
			} catch (error) {
				toast.error(error instanceof Error ? error.message : "保存小红书图卡素材失败");
				return null;
			} finally {
				setExporting(false);
				setExportProgress("");
			}
		},
		[
			article,
			body,
			cardMarkdown,
			exporting,
			fontSize,
			onEnsureSaved,
			onPackSaved,
			renderAllSlidesToJpeg,
			tags,
			themeId,
			title,
		],
	);

	const deletePack = useCallback(async () => {
		if (!article?.id || deleting) return;
		setDeleting(true);
		try {
			await deleteXiaohongshuPack(article.id);
			setSavedPack(null);
			onPackSaved?.(null);
			toast.success("已清空该文章的小红书图卡素材");
		} catch (error) {
			toast.error(error instanceof Error ? error.message : "清空失败");
		} finally {
			setDeleting(false);
		}
	}, [article?.id, deleting, onPackSaved]);

	return {
		title,
		setTitle,
		autoShortenTitle,
		body,
		setBody,
		tags,
		setTags,
		cardMarkdown,
		setCardMarkdown,
		syncWithArticle,
		resyncFromArticle,
		themeId,
		setThemeId,
		fontSize,
		setFontSize,
		theme,
		slides,
		imageDimensions,
		imagesLoadingCount,
		imagesFailedCount,
		titleLength,
		bodyLength,
		markdownLength,
		savedPack,
		loadingPack,
		exporting,
		exportProgress,
		deleting,
		downloadAll,
		renderAndSave,
		deletePack,
	};
}
