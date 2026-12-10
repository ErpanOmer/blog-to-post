import {
	createEstimationConfig,
	estimateBlockHeight,
	type EstimationConfig,
} from "./estimator";
import { parseMarkdownToBlocks } from "./parser";
import {
	XIAOHONGSHU_CARD_FORMAT,
	type CardOutputFormat,
	type CardSlide,
	type CardTheme,
	type ContentBlock,
} from "./types";

function computeInnerCardHeight(theme: CardTheme, format: CardOutputFormat): number {
	return Math.max(
		520,
		format.height
			- theme.layout.padding * 2
			- theme.layout.headerHeight
			- theme.layout.footerHeight
			- 28 // card vertical margin (14 * 2)
			- 4 // card border (2 * 2)
			- theme.layout.cardPadding * 2
			- theme.layout.accentBarHeight
			- 20, // accent bar marginBottom
	);
}

function makeEstimatedBlock(block: ContentBlock, config: EstimationConfig): ContentBlock {
	return {
		...block,
		estimatedHeight: estimateBlockHeight(block, config),
	};
}

function balanceInlineMarkdownSplit(head: string, tail: string): [string, string] {
	let h = head.trim();
	let t = tail.trim();

	// Balance bold (**...**) delimiters if a split fell inside a bold span.
	const boldCount = (h.match(/\*\*/g) ?? []).length;
	if (boldCount % 2 === 1) {
		h = `${h}**`;
		t = `**${t}`;
	}

	// Balance inline code (`...`) delimiters if a split fell inside an inline code span.
	const codeCount = (h.match(/`/g) ?? []).length;
	if (codeCount % 2 === 1) {
		h = `${h}\``;
		t = `\`${t}`;
	}

	h = h.replace(/\*\*\*\*/g, "").replace(/``/g, "").trim();
	t = t.replace(/\*\*\*\*/g, "").replace(/``/g, "").trim();
	return [h, t];
}

/**
 * Splits a paragraph or blockquote cleanly into [head, tail] without dropping
 * a single character so the current card fills naturally and the remainder
 * continues at the top of the next card.
 */
function splitTextBlockToFit(
	block: ContentBlock,
	remainingHeight: number,
	config: EstimationConfig,
	allowTightSplit: boolean,
): { head: ContentBlock; tail: ContentBlock } | null {
	const lineHeightPx = config.fontSize * config.lineHeight;
	const minLines = allowTightSplit ? 1 : 2;
	const extraPadding = block.kind === "blockquote" ? 44 : 0;
	if (remainingHeight < lineHeightPx * minLines + extraPadding + config.blockSpacing) {
		return null;
	}

	const text = block.content;
	// 1. Prefer splitting on sentence boundaries.
	const sentenceParts = text.split(/(?<=[。！？；.!?;])\s*/).filter(Boolean);
	if (sentenceParts.length > 1) {
		let headText = "";
		let splitIdx = 0;
		for (let i = 0; i < sentenceParts.length; i++) {
			const candidate = headText ? `${headText}${sentenceParts[i]}` : sentenceParts[i];
			const h = estimateBlockHeight({ ...block, content: candidate }, config);
			if (h <= remainingHeight) {
				headText = candidate;
				splitIdx = i + 1;
			} else {
				break;
			}
		}
		if (splitIdx > 0 && splitIdx < sentenceParts.length) {
			const tailText = sentenceParts.slice(splitIdx).join("").trim();
			if (headText.trim() && tailText) {
				const [balancedHead, balancedTail] = balanceInlineMarkdownSplit(headText, tailText);
				if (balancedHead && balancedTail) {
					return {
						head: makeEstimatedBlock({ ...block, content: balancedHead }, config),
						tail: makeEstimatedBlock({ ...block, content: balancedTail }, config),
					};
				}
			}
		}
	}

	// 2. Fallback: split on clause punctuation (comma / pause mark / colon).
	const clauseParts = text.split(/(?<=[，,、：:])\s*/).filter(Boolean);
	if (clauseParts.length > 1) {
		let headText = "";
		let splitIdx = 0;
		for (let i = 0; i < clauseParts.length; i++) {
			const candidate = headText ? `${headText}${clauseParts[i]}` : clauseParts[i];
			const h = estimateBlockHeight({ ...block, content: candidate }, config);
			if (h <= remainingHeight) {
				headText = candidate;
				splitIdx = i + 1;
			} else {
				break;
			}
		}
		if (splitIdx > 0 && splitIdx < clauseParts.length) {
			const tailText = clauseParts.slice(splitIdx).join("").trim();
			if (headText.trim() && tailText) {
				const [balancedHead, balancedTail] = balanceInlineMarkdownSplit(headText, tailText);
				if (balancedHead && balancedTail) {
					return {
						head: makeEstimatedBlock({ ...block, content: balancedHead }, config),
						tail: makeEstimatedBlock({ ...block, content: balancedTail }, config),
					};
				}
			}
		}
	}

	// 3. Final fallback for an unbroken mega-sentence: binary search largest fitting prefix on a safe boundary.
	const chars = Array.from(text);
	if (chars.length < 16) return null;

	let low = 1;
	let high = chars.length - 1;
	let best = 0;
	while (low <= high) {
		const mid = (low + high) >> 1;
		const candidate = chars.slice(0, mid).join("");
		if (estimateBlockHeight({ ...block, content: candidate }, config) <= remainingHeight) {
			best = mid;
			low = mid + 1;
		} else {
			high = mid - 1;
		}
	}
	if (best <= 0 || best >= chars.length) return null;

	// Avoid splitting inside an ASCII word or markdown **bold** / `code` delimiter when possible.
	let cut = best;
	while (cut > 8 && /[A-Za-z0-9*_`]/.test(chars[cut - 1]) && /[A-Za-z0-9*_`]/.test(chars[cut])) {
		cut -= 1;
	}
	const [headStr, tailStr] = balanceInlineMarkdownSplit(
		chars.slice(0, cut).join(""),
		chars.slice(cut).join(""),
	);
	if (!headStr || !tailStr) return null;

	return {
		head: makeEstimatedBlock({ ...block, content: headStr }, config),
		tail: makeEstimatedBlock({ ...block, content: tailStr }, config),
	};
}

function splitListBlockToFit(
	block: ContentBlock,
	remainingHeight: number,
	config: EstimationConfig,
): { head: ContentBlock; tail: ContentBlock } | null {
	const items = block.items ?? block.content.split("\n");
	if (items.length <= 1) return null;

	const kept: string[] = [];
	for (const item of items) {
		const candidateItems = [...kept, item];
		const h = estimateBlockHeight(
			{ ...block, items: candidateItems, content: candidateItems.join("\n") },
			config,
		);
		if (h <= remainingHeight) {
			kept.push(item);
		} else {
			break;
		}
	}

	if (kept.length === 0 || kept.length >= items.length) return null;

	const rest = items.slice(kept.length);
	const start = block.orderedStart ?? 1;
	return {
		head: makeEstimatedBlock({
			...block,
			orderedStart: start,
			items: kept,
			content: kept.join("\n"),
		}, config),
		tail: makeEstimatedBlock({
			...block,
			orderedStart: start + kept.length,
			items: rest,
			content: rest.join("\n"),
		}, config),
	};
}

function splitCodeBlockToFit(
	block: ContentBlock,
	remainingHeight: number,
	config: EstimationConfig,
	minLines: number,
): { head: ContentBlock; tail: ContentBlock } | null {
	const lines = block.content.replace(/\r\n/g, "\n").split("\n");
	if (lines.length <= minLines) return null;

	const kept: string[] = [];
	for (const line of lines) {
		const candidate = [...kept, line].join("\n");
		const h = estimateBlockHeight({ ...block, content: candidate }, config);
		if (h <= remainingHeight) {
			kept.push(line);
		} else {
			break;
		}
	}

	if (kept.length < minLines || kept.length >= lines.length) return null;

	const rest = lines.slice(kept.length);
	return {
		head: makeEstimatedBlock({ ...block, content: kept.join("\n") }, config),
		tail: makeEstimatedBlock({ ...block, content: rest.join("\n") }, config),
	};
}

function splitTableBlockToFit(
	block: ContentBlock,
	remainingHeight: number,
	config: EstimationConfig,
): { head: ContentBlock; tail: ContentBlock } | null {
	const headers = block.headers ?? [];
	const rows = block.rows ?? [];
	if (rows.length <= 1) return null;

	const kept: string[][] = [];
	for (const row of rows) {
		const candidateRows = [...kept, row];
		const h = estimateBlockHeight({ ...block, headers, rows: candidateRows }, config);
		if (h <= remainingHeight) {
			kept.push(row);
		} else {
			break;
		}
	}

	if (kept.length === 0 || kept.length >= rows.length) return null;

	const rest = rows.slice(kept.length);
	return {
		head: makeEstimatedBlock({
			...block,
			headers,
			rows: kept,
			content: [headers.join(" | "), ...kept.map((r) => r.join(" | "))].join("\n"),
		}, config),
		tail: makeEstimatedBlock({
			...block,
			headers,
			rows: rest,
			content: [headers.join(" | "), ...rest.map((r) => r.join(" | "))].join("\n"),
		}, config),
	};
}

export function paginateMarkdownToSlides(
	markdown: string,
	theme: CardTheme,
	options: {
		coverTitle?: string;
		fallbackTitle?: string;
		tags?: string[];
		maxPages?: number;
		format?: CardOutputFormat;
	} = {},
): CardSlide[] {
	const format = options.format ?? XIAOHONGSHU_CARD_FORMAT;
	const maxPages = Math.max(2, Math.min(18, options.maxPages ?? format.maxPages));
	const maxContentPages = maxPages - 1;
	const parsed = parseMarkdownToBlocks(markdown, options.fallbackTitle);
	const resolvedCoverTitle = (options.coverTitle || "").trim() || parsed.coverTitle;

	const config = createEstimationConfig(theme, format);
	const innerCardHeight = computeInnerCardHeight(theme, format);
	// Fill cards closely (~93% height budget) to avoid large blank gaps while preventing clipping.
	const availableHeight = Math.floor(innerCardHeight * 0.93);
	const minHeadingFollowHeight = Math.ceil(config.fontSize * config.lineHeight * 2 + config.blockSpacing);

	const queue: ContentBlock[] = parsed.blocks.map((block) => makeEstimatedBlock(block, config));
	const pages: ContentBlock[][] = [];
	let currentPage: ContentBlock[] = [];
	let currentHeight = 0;

	const commitPage = () => {
		// Never leave a dangling horizontal divider at the very bottom of a card.
		while (currentPage.length > 0 && currentPage[currentPage.length - 1].kind === "thematic-break") {
			currentPage.pop();
		}
		if (currentPage.length === 0) {
			currentHeight = 0;
			return;
		}
		if (pages.length < maxContentPages) {
			pages.push(currentPage);
		}
		currentPage = [];
		currentHeight = 0;
	};

	while (queue.length > 0 && pages.length < maxContentPages) {
		const block = queue.shift()!;

		if (block.kind === "page-break") {
			commitPage();
			continue;
		}

		// Keep blog `---` horizontal rules as subtle in-flow dividers, never at the top of a fresh card.
		if (block.kind === "thematic-break" && currentPage.length === 0) {
			continue;
		}

		const remaining = availableHeight - currentHeight;

		// Prevent orphaned headings at the bottom of a card: ensure room for heading + at least 2 body lines.
		if (block.kind === "heading" && currentPage.length > 0) {
			if (block.estimatedHeight + minHeadingFollowHeight > remaining) {
				commitPage();
				if (pages.length >= maxContentPages) break;
				currentPage.push(block);
				currentHeight += block.estimatedHeight;
				continue;
			}
		}

		// Fits cleanly in remaining space on current card.
		if (block.estimatedHeight <= remaining) {
			currentPage.push(block);
			currentHeight += block.estimatedHeight;
			continue;
		}

		// Does not fit whole in remaining space: try lossless splitting to fill the current card first.
		const isFreshPage = currentPage.length === 0;
		let split: { head: ContentBlock; tail: ContentBlock } | null = null;
		if (block.kind === "paragraph" || block.kind === "blockquote") {
			split = splitTextBlockToFit(block, remaining, config, isFreshPage);
		} else if (block.kind === "list") {
			split = splitListBlockToFit(block, remaining, config);
		} else if (block.kind === "code") {
			split = splitCodeBlockToFit(block, remaining, config, isFreshPage ? 1 : 3);
		} else if (block.kind === "table") {
			split = splitTableBlockToFit(block, remaining, config);
		}

		if (split) {
			currentPage.push(split.head);
			currentHeight += split.head.estimatedHeight;
			commitPage();
			queue.unshift(split.tail);
			continue;
		}

		// Cannot split meaningfully into remaining space: move whole block to next card.
		if (!isFreshPage) {
			const lastBlock = currentPage[currentPage.length - 1];
			if (lastBlock?.kind === "heading" && currentPage.length > 1) {
				const carriedHeading = currentPage.pop()!;
				commitPage();
				if (pages.length >= maxContentPages) break;
				currentPage.push(carriedHeading);
				currentHeight = carriedHeading.estimatedHeight;
				queue.unshift(block);
				continue;
			}
			commitPage();
			queue.unshift(block);
			continue;
		}

		// Single unsplittable block taller than an entire empty card: place it as-is to guarantee progress.
		currentPage.push(block);
		currentHeight += block.estimatedHeight;
		commitPage();
	}

	commitPage();

	const totalPages = 1 + pages.length;
	const slides: CardSlide[] = [
		{
			type: "cover",
			title: resolvedCoverTitle,
			subtitle: "",
			tags: [],
			pageNumber: 1,
			totalPages,
		},
	];

	let carryTitle = resolvedCoverTitle;
	pages.forEach((pageBlocks, index) => {
		const headingBlock = pageBlocks.find((b) => b.kind === "heading");
		if (headingBlock) {
			carryTitle = headingBlock.content.slice(0, 24);
		}
		slides.push({
			type: "content",
			title: carryTitle,
			blocks: pageBlocks,
			pageNumber: index + 2,
			totalPages,
			densityScale: 1,
			trimmed: false,
		});
	});

	return slides;
}
