import type { CardOutputFormat, CardTheme, ContentBlock } from "./types";

export interface EstimationConfig {
	containerWidth: number;
	fontSize: number;
	codeFontSize: number;
	lineHeight: number;
	avgCharWidth: number;
	headingScale: number;
	codeLineHeight: number;
	blockSpacing: number;
}

export function createEstimationConfig(
	theme: CardTheme,
	format: CardOutputFormat,
): EstimationConfig {
	// Subtract outer padding, card padding, and 2px border on both sides.
	const containerWidth = format.width - theme.layout.padding * 2 - theme.layout.cardPadding * 2 - 4;
	return {
		containerWidth,
		fontSize: theme.typography.bodySize,
		codeFontSize: theme.typography.codeSize,
		lineHeight: theme.typography.lineHeight,
		// Balanced CJK/English line-wrapping width factor at 38px body size (~27 chars/line).
		avgCharWidth: theme.typography.bodySize * 1.03,
		headingScale: theme.typography.contentTitleSize / theme.typography.bodySize,
		codeLineHeight: 1.54,
		blockSpacing: theme.layout.blockSpacing,
	};
}

export function visualCharLength(text: string): number {
	const inlineCodeSpans = (text.match(/`[^`]+`/g) ?? []).length;
	const hasBold = /\*\*[^*]+\*\*/.test(text);
	const stripped = text.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1");

	let units = 0;
	for (const ch of stripped) {
		const code = ch.codePointAt(0) ?? 0;
		units += code > 0x7f ? 1.0 : 0.58;
	}

	if (hasBold) units *= 1.04;
	units += inlineCodeSpans * 1.3;
	return units;
}

function estimateCodeVisualLines(code: string, availableWidth: number, codeFontSize: number): number {
	const colsPerLine = Math.max(16, Math.floor(availableWidth / (codeFontSize * 0.62)));
	const rawLines = code.replace(/\r\n/g, "\n").split("\n");
	let total = 0;
	for (const line of rawLines) {
		if (!line) {
			total += 1;
			continue;
		}
		let cols = 0;
		for (const ch of line) {
			const codePoint = ch.codePointAt(0) ?? 0;
			cols += codePoint > 0x7f ? 1.7 : 1.0;
		}
		total += Math.max(1, Math.ceil(cols / colsPerLine));
	}
	return Math.max(1, total);
}

export function estimateBlockHeight(block: ContentBlock, config: EstimationConfig): number {
	const {
		containerWidth,
		fontSize,
		codeFontSize,
		lineHeight,
		avgCharWidth,
		headingScale,
		codeLineHeight,
		blockSpacing,
	} = config;

	let height = 0;
	switch (block.kind) {
		case "heading": {
			const headingSize = fontSize * headingScale * (block.level === 3 ? 0.88 : 1);
			const headingWidth = Math.max(120, containerWidth - 24);
			const charsPerLine = Math.max(1, Math.floor(headingWidth / (headingSize * 1.03)));
			const lines = Math.max(1, Math.ceil(visualCharLength(block.content) / charsPerLine));
			height = lines * headingSize * 1.4 + 8;
			break;
		}
		case "paragraph": {
			const charsPerLine = Math.max(1, Math.floor(containerWidth / avgCharWidth));
			const lines = Math.max(1, Math.ceil(visualCharLength(block.content) / charsPerLine));
			height = lines * fontSize * lineHeight;
			break;
		}
		case "list": {
			const items = block.items ?? block.content.split("\n");
			const listWidth = Math.max(120, containerWidth - 58);
			const charsPerLine = Math.max(1, Math.floor(listWidth / avgCharWidth));
			let totalLines = 0;
			for (const item of items) {
				totalLines += Math.max(1, Math.ceil(visualCharLength(item) / charsPerLine));
			}
			height = totalLines * fontSize * lineHeight + Math.max(0, items.length - 1) * 12;
			break;
		}
		case "code": {
			const codeWidth = Math.max(160, containerWidth - 52);
			const visualLines = estimateCodeVisualLines(block.content, codeWidth, codeFontSize);
			height = visualLines * codeFontSize * codeLineHeight + 48;
			break;
		}
		case "blockquote": {
			const quoteWidth = Math.max(120, containerWidth - 62);
			const quoteFontSize = fontSize * 0.94;
			const charsPerLine = Math.max(1, Math.floor(quoteWidth / (quoteFontSize * 1.03)));
			const lines = Math.max(1, Math.ceil(visualCharLength(block.content) / charsPerLine));
			height = lines * quoteFontSize * lineHeight + 44;
			break;
		}
		case "table": {
			const colCount = Math.max(1, block.headers?.length ?? block.rows?.[0]?.length ?? 1);
			const cellWidth = Math.max(80, (containerWidth / colCount) - 24);
			const tableFontSize = fontSize * 0.80;
			const charsPerCellLine = Math.max(4, Math.floor(cellWidth / (tableFontSize * 1.03)));
			let totalHeight = 0;
			if (block.headers?.length) {
				const maxHeaderLines = Math.max(
					1,
					...block.headers.map((h) => Math.ceil(visualCharLength(h) / charsPerCellLine)),
				);
				totalHeight += maxHeaderLines * tableFontSize * 1.48 + 24;
			}
			for (const row of block.rows ?? []) {
				const maxRowLines = Math.max(
					1,
					...row.map((cell) => Math.ceil(visualCharLength(cell) / charsPerCellLine)),
				);
				totalHeight += maxRowLines * tableFontSize * 1.48 + 20;
			}
			height = Math.max(tableFontSize * 3, totalHeight) + 10;
			break;
		}
		case "thematic-break": {
			height = 24;
			break;
		}
		default:
			height = fontSize * lineHeight;
	}

	return Math.ceil(height + blockSpacing);
}

export function estimateAllBlocks(
	blocks: ContentBlock[],
	config: EstimationConfig,
): ContentBlock[] {
	return blocks.map((block) => ({
		...block,
		estimatedHeight: estimateBlockHeight(block, config),
	}));
}

export function estimateBlocksTotalHeight(
	blocks: ContentBlock[],
	config: EstimationConfig,
): number {
	return blocks.reduce((sum, block) => sum + estimateBlockHeight(block, config), 0);
}
