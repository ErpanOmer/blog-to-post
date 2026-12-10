import type { XiaohongshuCardThemeId } from "@/shared/types";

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
	estimatedHeight: number;
}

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
	title: string;
	blocks: ContentBlock[];
	pageNumber: number;
	totalPages: number;
	densityScale?: number;
	trimmed?: boolean;
}

export type CardSlide = CoverSlide | ContentSlide;

export interface CardThemeColors {
	coverBackground: string;
	contentBackground: string;
	cardBackground: string;
	cardBorder: string;
	titleColor: string;
	subtitleColor: string;
	bodyColor: string;
	accentColor: string;
	tagBackground: string;
	tagForeground: string;
	footerBackground: string;
	footerForeground: string;
	codeBackground: string;
	codeForeground: string;
	blockquoteBorder: string;
	blockquoteBackground: string;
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
	padding: number;
	cardPadding: number;
	cardBorderRadius: number;
	headerHeight: number;
	footerHeight: number;
	blockSpacing: number;
	accentBarHeight: number;
}

export interface CardTheme {
	id: XiaohongshuCardThemeId;
	displayName: string;
	displayNameZh: string;
	colors: CardThemeColors;
	typography: CardThemeTypography;
	layout: CardThemeLayout;
	coverStyle: "editorial" | "left-aligned" | "centered";
}
