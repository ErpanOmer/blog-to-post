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
	type ImageDimensionsMap,
} from "./types";

function computeInnerBodyHeight(theme: CardTheme, format: CardOutputFormat): number {
	return Math.max(
		600,
		format.height
			- theme.layout.paddingTop
			- theme.layout.paddingBottom
			- theme.layout.headerHeight
			- theme.layout.footerHeight
			- 44, // breathing space below running header & above running footer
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

	const boldCount = (h.match(/\*\*/g) ?? []).length;
	if (boldCount % 2 === 1) {
		h = `${h}**`;
		t = `**${t}`;
	}

	const codeCount = (h.match(/`/g) ?? []).length;
	if (codeCount % 2 === 1) {
		h = `${h}\``;
		t = `\`${t}`;
	}

	const strikeCount = (h.match(/~~/g) ?? []).length;
	if (strikeCount % 2 === 1) {
		h = `${h}~~`;
		t = `~~${t}`;
	}

	h = h.replace(/\*\*\*\*/g, "").replace(/~~~~/g, "").replace(/``/g, "").trim();
	t = t.replace(/\*\*\*\*/g, "").replace(/~~~~/g, "").replace(/``/g, "").trim();
	return [h, t];
}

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
	// 1. Prefer sentence boundaries.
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

	// 2. Fallback: clause punctuation.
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

	// 3. Final fallback: binary search largest fitting prefix on a word-safe boundary.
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

	let cut = best;
	while (cut > 8 && /[A-Za-z0-9*_`~]/.test(chars[cut - 1]) && /[A-Za-z0-9*_`~]/.test(chars[cut])) {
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

function truncateRunningHead(text: string, maxChars = 26): string {
	const chars = Array.from(text.trim());
	if (chars.length <= maxChars) return chars.join("");
	return `${chars.slice(0, maxChars - 1).join("")}…`;
}

export function paginateMarkdownToSlides(
	markdown: string,
	theme: CardTheme,
	options: {
		coverTitle?: string;
		fallbackTitle?: string;
		maxPages?: number;
		format?: CardOutputFormat;
		imageDimensions?: ImageDimensionsMap;
	} = {},
): CardSlide[] {
	const format = options.format ?? XIAOHONGSHU_CARD_FORMAT;
	const maxPages = Math.max(2, Math.min(18, options.maxPages ?? format.maxPages));
	const maxContentPages = maxPages - 1;
	const parsed = parseMarkdownToBlocks(markdown, options.fallbackTitle);
	const resolvedCoverTitle = (options.coverTitle || "").trim() || parsed.coverTitle;
	const shortBookTitle = truncateRunningHead(resolvedCoverTitle, 18);

	const config = createEstimationConfig(theme, format, options.imageDimensions);
	const innerBodyHeight = computeInnerBodyHeight(theme, format);
	// Fill ~94% of book body area so pages read like a full e-book page without clipping.
	const availableHeight = Math.floor(innerBodyHeight * 0.94);
	const minHeadingFollowHeight = Math.ceil(config.fontSize * config.lineHeight * 2 + config.blockSpacing);

	const queue: ContentBlock[] = parsed.blocks.map((block) => makeEstimatedBlock(block, config));
	const pages: ContentBlock[][] = [];
	let currentPage: ContentBlock[] = [];
	let currentHeight = 0;

	const commitPage = () => {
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

		if (block.kind === "thematic-break" && currentPage.length === 0) {
			continue;
		}

		const remaining = availableHeight - currentHeight;

		// Prevent orphaned headings at the bottom of a page: require room for heading + next image or 2 lines of body.
		if (block.kind === "heading" && currentPage.length > 0) {
			const nextBlock = queue[0];
			const requiredFollowHeight = nextBlock?.kind === "image"
				? nextBlock.estimatedHeight
				: minHeadingFollowHeight;
			if (block.estimatedHeight + requiredFollowHeight > remaining) {
				commitPage();
				if (pages.length >= maxContentPages) break;
				currentPage.push(block);
				currentHeight += block.estimatedHeight;
				continue;
			}
		}

		// Fits cleanly in remaining space on current page.
		if (block.estimatedHeight <= remaining) {
			currentPage.push(block);
			currentHeight += block.estimatedHeight;
			continue;
		}

		// Try lossless splitting for splittable text/list/code/table blocks (never split images).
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

		// Move unsplittable block (e.g. image or tall short-block) to next page; carry a trailing heading with it.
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

		// Single unsplittable block taller than an empty page: place as-is to guarantee progress.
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

	// Authentic WeRead / book running-head tracking:
	// - If a page starts with a heading, that heading is its running header.
	// - Otherwise, it carries the active chapter heading from previous pages (or book title before any heading).
	// - Any H2 (or H3 before any H2) encountered on the page updates the active chapter for subsequent pages.
	let activeChapter = resolvedCoverTitle;
	let hasSeenH2 = false;

	pages.forEach((pageBlocks, index) => {
		const firstBlock = pageBlocks[0];
		const pageHeader = firstBlock?.kind === "heading"
			? truncateRunningHead(firstBlock.content)
			: truncateRunningHead(activeChapter);

		for (const blk of pageBlocks) {
			if (blk.kind !== "heading") continue;
			if (blk.level === 2) {
				hasSeenH2 = true;
				activeChapter = blk.content;
			} else if (!hasSeenH2 && blk.level === 3) {
				activeChapter = blk.content;
			}
		}

		const pageNumber = index + 2;
		slides.push({
			type: "content",
			title: pageHeader,
			bookTitle: shortBookTitle,
			blocks: pageBlocks,
			pageNumber,
			totalPages,
			readingProgress: Math.round((pageNumber / totalPages) * 100),
			densityScale: 1,
			trimmed: false,
		});
	});

	return slides;
}
