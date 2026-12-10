import type { XiaohongshuCardFontSize, XiaohongshuCardThemeId } from "@/shared/types";
import type { CardTheme } from "./types";

const BOOK_SERIF_STACK = '"Songti SC", "Noto Serif SC", "Source Han Serif SC", "STSong", Georgia, serif';
const BOOK_SANS_STACK = '"PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Microsoft YaHei", system-ui, -apple-system, sans-serif';
const BOOK_MONO_STACK = '"JetBrains Mono", "Fira Code", "SF Mono", Consolas, monospace';

const BASE_LAYOUT = {
	paddingX: 86,
	paddingTop: 60,
	paddingBottom: 52,
	headerHeight: 58,
	footerHeight: 54,
	blockSpacing: 24,
	maxImageHeight: 620,
} as const;

const FONT_SIZE_PRESETS: Record<
	XiaohongshuCardFontSize,
	{
		bodySize: number;
		contentTitleSize: number;
		codeSize: number;
		blockSpacing: number;
		lineHeight: number;
	}
> = {
	sm: {
		bodySize: 34,
		contentTitleSize: 44,
		codeSize: 25,
		blockSpacing: 20,
		lineHeight: 1.72,
	},
	md: {
		bodySize: 38,
		contentTitleSize: 48,
		codeSize: 28,
		blockSpacing: 24,
		lineHeight: 1.74,
	},
	lg: {
		bodySize: 42,
		contentTitleSize: 52,
		codeSize: 31,
		blockSpacing: 26,
		lineHeight: 1.74,
	},
};

export const CARD_THEMES: Record<XiaohongshuCardThemeId, CardTheme> = {
	editorial: {
		id: "editorial",
		fontSize: "md",
		displayName: "Sepia Paper",
		displayNameZh: "羊皮纸",
		swatchColor: "#EDE2CE",
		colors: {
			pageBackground: "#F6F1E7",
			coverBackground: "#F6F1E7",
			hairlineColor: "#DFD3BF",
			titleColor: "#261E18",
			bodyColor: "#332922",
			mutedColor: "#8A7968",
			accentColor: "#A66E46",
			codeBackground: "#ECE4D5",
			codeForeground: "#4A3425",
			codeBorder: "#DFD3BF",
			blockquoteBorder: "#B5845E",
			blockquoteBackground: "#EFE8DA",
			blockquoteText: "#5B4A3C",
			imageBorder: "#DDD0BC",
			imageBackground: "#FAF6EE",
			progressTrack: "#E3D8C6",
		},
		typography: {
			titleFontFamily: BOOK_SERIF_STACK,
			bodyFontFamily: BOOK_SANS_STACK,
			codeFontFamily: BOOK_MONO_STACK,
			coverTitleSize: 96,
			contentTitleSize: 48,
			bodySize: 38,
			codeSize: 28,
			lineHeight: 1.74,
		},
		layout: { ...BASE_LAYOUT },
	},
	"minimal-mono": {
		id: "minimal-mono",
		fontSize: "md",
		displayName: "Pure White",
		displayNameZh: "素白纸",
		swatchColor: "#FFFFFF",
		colors: {
			pageBackground: "#FFFFFF",
			coverBackground: "#FFFFFF",
			hairlineColor: "#E6E7EB",
			titleColor: "#141414",
			bodyColor: "#262626",
			mutedColor: "#8C8C8C",
			accentColor: "#4F46E5",
			codeBackground: "#F5F6F8",
			codeForeground: "#24292F",
			codeBorder: "#E6E8EC",
			blockquoteBorder: "#4F46E5",
			blockquoteBackground: "#F7F8FC",
			blockquoteText: "#4B5563",
			imageBorder: "#E5E7EB",
			imageBackground: "#FAFAFA",
			progressTrack: "#ECEEF2",
		},
		typography: {
			titleFontFamily: BOOK_SERIF_STACK,
			bodyFontFamily: BOOK_SANS_STACK,
			codeFontFamily: BOOK_MONO_STACK,
			coverTitleSize: 96,
			contentTitleSize: 48,
			bodySize: 38,
			codeSize: 28,
			lineHeight: 1.74,
		},
		layout: { ...BASE_LAYOUT },
	},
	"fresh-notes": {
		id: "fresh-notes",
		fontSize: "md",
		displayName: "Eye-Care Sage",
		displayNameZh: "护眼青",
		swatchColor: "#DCEBDD",
		colors: {
			pageBackground: "#EAF2EA",
			coverBackground: "#EAF2EA",
			hairlineColor: "#CADCCA",
			titleColor: "#182B1F",
			bodyColor: "#243A2C",
			mutedColor: "#617B69",
			accentColor: "#2E7D5B",
			codeBackground: "#DFEBDF",
			codeForeground: "#1C4535",
			codeBorder: "#C5D9C6",
			blockquoteBorder: "#2E7D5B",
			blockquoteBackground: "#E1EDE2",
			blockquoteText: "#365443",
			imageBorder: "#C6DAC7",
			imageBackground: "#F2F7F2",
			progressTrack: "#CFE1D0",
		},
		typography: {
			titleFontFamily: BOOK_SERIF_STACK,
			bodyFontFamily: BOOK_SANS_STACK,
			codeFontFamily: BOOK_MONO_STACK,
			coverTitleSize: 96,
			contentTitleSize: 48,
			bodySize: 38,
			codeSize: 28,
			lineHeight: 1.74,
		},
		layout: { ...BASE_LAYOUT },
	},
	"tech-pulse": {
		id: "tech-pulse",
		fontSize: "md",
		displayName: "Night Ink",
		displayNameZh: "夜间墨",
		swatchColor: "#1D2128",
		colors: {
			pageBackground: "#191B1F",
			coverBackground: "#191B1F",
			hairlineColor: "#2C313A",
			titleColor: "#EDEFF2",
			bodyColor: "#CFD5DF",
			mutedColor: "#7E8794",
			accentColor: "#60A5FA",
			codeBackground: "#22262E",
			codeForeground: "#93C5FD",
			codeBorder: "#303642",
			blockquoteBorder: "#60A5FA",
			blockquoteBackground: "#20242C",
			blockquoteText: "#A6B0BF",
			imageBorder: "#2E3440",
			imageBackground: "#20232A",
			progressTrack: "#2B303A",
		},
		typography: {
			titleFontFamily: BOOK_SERIF_STACK,
			bodyFontFamily: BOOK_SANS_STACK,
			codeFontFamily: BOOK_MONO_STACK,
			coverTitleSize: 96,
			contentTitleSize: 48,
			bodySize: 38,
			codeSize: 28,
			lineHeight: 1.74,
		},
		layout: { ...BASE_LAYOUT },
	},
};

export const CARD_THEME_LIST: CardTheme[] = [
	CARD_THEMES.editorial,
	CARD_THEMES["minimal-mono"],
	CARD_THEMES["fresh-notes"],
	CARD_THEMES["tech-pulse"],
];

export const CARD_FONT_SIZE_OPTIONS: Array<{ id: XiaohongshuCardFontSize; label: string }> = [
	{ id: "sm", label: "小" },
	{ id: "md", label: "中" },
	{ id: "lg", label: "大" },
];

export function getCardTheme(id: XiaohongshuCardThemeId): CardTheme {
	return CARD_THEMES[id] ?? CARD_THEMES.editorial;
}

export function resolveCardTheme(
	id: XiaohongshuCardThemeId,
	fontSize: XiaohongshuCardFontSize = "md",
): CardTheme {
	const base = getCardTheme(id);
	const preset = FONT_SIZE_PRESETS[fontSize] ?? FONT_SIZE_PRESETS.md;
	return {
		...base,
		fontSize,
		typography: {
			...base.typography,
			bodySize: preset.bodySize,
			contentTitleSize: preset.contentTitleSize,
			codeSize: preset.codeSize,
			lineHeight: preset.lineHeight,
		},
		layout: {
			...base.layout,
			blockSpacing: preset.blockSpacing,
		},
	};
}
