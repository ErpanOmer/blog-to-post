import type { XiaohongshuCardFontSize, XiaohongshuCardThemeId } from "@/shared/types";

export interface CardOutputFormat {
	id: "xiaohongshu";
	width: number;
	height: number;
	maxPages: number;
}

export const XIAOHONGSHU_CARD_FORMAT: CardOutputFormat = {
	id: "xiaohongshu",
	width: 1242,
	height: 1660,
	maxPages: 18,
};

export type ContentBlockKind =
	| "heading"
	| "paragraph"
	| "list"
	| "code"
	| "blockquote"
	| "table"
	| "image"
	| "thematic-break"
	| "page-break";

export interface ContentBlock {
	kind: ContentBlockKind;
	content: string;
	level?: number;
	ordered?: boolean;
	orderedStart?: number;
	items?: string[];
	lang?: string;
	headers?: string[];
	rows?: string[][];
	src?: string;
	alt?: string;
	caption?: string;
	estimatedHeight: number;
}

export interface ImageDimensions {
	width: number;
	height: number;
	failed?: boolean;
}

export type ImageDimensionsMap = Record<string, ImageDimensions>;

export interface CoverSlide {
	type: "cover";
	title: string;
	subtitle: string;
	tags: string[];
	pageNumber: number;
	totalPages: number;
}

export interface ContentSlide {
	type: "content";
	/** Running chapter / section title rendered in the top book header. */
	title: string;
	/** Short article/book title shown subtly in header when distinct from chapter title. */
	bookTitle: string;
	blocks: ContentBlock[];
	pageNumber: number;
	totalPages: number;
	readingProgress: number;
	densityScale?: number;
	trimmed?: boolean;
}

export type CardSlide = CoverSlide | ContentSlide;

export interface CardThemeColors {
	pageBackground: string;
	coverBackground: string;
	hairlineColor: string;
	titleColor: string;
	bodyColor: string;
	mutedColor: string;
	accentColor: string;
	codeBackground: string;
	codeForeground: string;
	codeBorder: string;
	blockquoteBorder: string;
	blockquoteBackground: string;
	blockquoteText: string;
	imageBorder: string;
	imageBackground: string;
	progressTrack: string;
}

export interface CardThemeTypography {
	titleFontFamily: string;
	bodyFontFamily: string;
	codeFontFamily: string;
	coverTitleSize: number;
	contentTitleSize: number;
	bodySize: number;
	codeSize: number;
	lineHeight: number;
}

export interface CardThemeLayout {
	paddingX: number;
	paddingTop: number;
	paddingBottom: number;
	headerHeight: number;
	footerHeight: number;
	blockSpacing: number;
	maxImageHeight: number;
}

export interface CardTheme {
	id: XiaohongshuCardThemeId;
	fontSize: XiaohongshuCardFontSize;
	displayName: string;
	displayNameZh: string;
	swatchColor: string;
	colors: CardThemeColors;
	typography: CardThemeTypography;
	layout: CardThemeLayout;
}
