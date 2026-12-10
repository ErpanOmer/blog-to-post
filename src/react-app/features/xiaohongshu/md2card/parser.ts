import { marked, type Token, type Tokens } from "marked";
import { isFilenameLikeAlt, normalizeImageUrl } from "./images";
import type { ContentBlock } from "./types";

export interface ParsedCardMarkdown {
	coverTitle: string;
	coverSubtitle: string;
	blocks: ContentBlock[];
}

const PAGE_BREAK_MARKER = "__MD2CARD_EXPLICIT_PAGE_BREAK__";

// Matches linked Markdown images, plain Markdown images, HTML <figure> containing <img>, or standalone HTML <img>.
const INLINE_IMAGE_RE = /\[!\[([^\]]*)\]\(([^)\n]+)\)\]\([^)\n]+\)|!\[([^\]]*)\]\(([^)\n]+)\)|<figure\b[^>]*>[\s\S]*?<img\b[^>]*>[\s\S]*?<\/figure>|<img\b[^>]*\/?>/gi;

function extractMarkdownImageHref(rawTarget: string): string {
	const trimmed = rawTarget.trim();
	if (!trimmed) return "";
	if (trimmed.startsWith("<")) {
		const closeIdx = trimmed.indexOf(">");
		if (closeIdx > 1) {
			return normalizeImageUrl(trimmed.slice(1, closeIdx));
		}
	}
	// Strip optional Markdown title suffix: url "title" or url 'title'
	const withoutTitle = trimmed.replace(/\s+(?:"[^"]*"|'[^']*')\s*$/, "").trim();
	return normalizeImageUrl(withoutTitle);
}

function parseHtmlAttr(tag: string, attrName: string): string {
	const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
	const match = tag.match(re);
	return (match?.[1] ?? match?.[2] ?? match?.[3] ?? "").trim();
}

function buildImageBlock(rawSrc: string, rawAlt = "", explicitCaption = ""): ContentBlock | null {
	const src = normalizeImageUrl(rawSrc);
	if (!src) return null;
	const alt = rawAlt.trim();
	const cleanedExplicit = explicitCaption.replace(/<[^>]+>/g, "").trim();
	const caption = cleanedExplicit || (!isFilenameLikeAlt(alt) ? alt : "");
	return {
		kind: "image",
		src,
		alt,
		caption,
		content: caption || alt || src,
		estimatedHeight: 0,
	};
}

function extractImagesFromHtml(html: string): ContentBlock[] {
	const blocks: ContentBlock[] = [];
	if (!html || !/<img\b/i.test(html)) return blocks;

	// First match <figure> blocks so we preserve <figcaption>.
	const figureRe = /<figure\b[^>]*>([\s\S]*?)<\/figure>/gi;
	let remaining = html;
	let figMatch: RegExpExecArray | null;
	while ((figMatch = figureRe.exec(html)) !== null) {
		const inner = figMatch[1] ?? "";
		const imgMatch = inner.match(/<img\b[^>]*\/?>/i);
		if (!imgMatch) continue;
		const captionMatch = inner.match(/<figcaption\b[^>]*>([\s\S]*?)<\/figcaption>/i);
		const src = parseHtmlAttr(imgMatch[0], "src");
		const alt = parseHtmlAttr(imgMatch[0], "alt");
		const block = buildImageBlock(src, alt, captionMatch?.[1] ?? "");
		if (block) blocks.push(block);
		remaining = remaining.replace(figMatch[0], "");
	}

	const imgRe = /<img\b[^>]*\/?>/gi;
	let imgMatch: RegExpExecArray | null;
	while ((imgMatch = imgRe.exec(remaining)) !== null) {
		const src = parseHtmlAttr(imgMatch[0], "src");
		const alt = parseHtmlAttr(imgMatch[0], "alt");
		const block = buildImageBlock(src, alt);
		if (block) blocks.push(block);
	}

	return blocks;
}

function cleanInlineText(raw: string): string {
	return (raw || "")
		.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<[^>]+>/g, "")
		.replace(/[ \t]+\n/g, "\n")
		.trim();
}

/**
 * Splits a raw text/paragraph string into interleaved 1:1 paragraph and image
 * blocks in exact document order.
 */
function splitMixedTextAndImages(raw: string): ContentBlock[] {
	const result: ContentBlock[] = [];
	const regex = new RegExp(INLINE_IMAGE_RE.source, "gi");
	let lastIndex = 0;
	let match: RegExpExecArray | null;

	const pushParagraph = (segment: string) => {
		const cleaned = cleanInlineText(segment);
		if (!cleaned) return;
		result.push({
			kind: "paragraph",
			content: cleaned,
			estimatedHeight: 0,
		});
	};

	while ((match = regex.exec(raw)) !== null) {
		if (match.index > lastIndex) {
			pushParagraph(raw.slice(lastIndex, match.index));
		}

		const full = match[0];
		if (match[2] !== undefined) {
			// Linked Markdown image: [![alt](src)](link)
			const block = buildImageBlock(extractMarkdownImageHref(match[2]), match[1] ?? "");
			if (block) result.push(block);
		} else if (match[4] !== undefined) {
			// Standard Markdown image: ![alt](src)
			const block = buildImageBlock(extractMarkdownImageHref(match[4]), match[3] ?? "");
			if (block) result.push(block);
		} else if (/^<(?:figure|img)\b/i.test(full)) {
			result.push(...extractImagesFromHtml(full));
		}

		lastIndex = regex.lastIndex;
	}

	if (lastIndex < raw.length) {
		pushParagraph(raw.slice(lastIndex));
	}

	return result;
}

function extractListItemParts(item: Tokens.ListItem): { text: string; images: ContentBlock[] } {
	const source = item.text || item.raw.replace(/^[-*+\d.)\s]+/, "");
	const pieces = splitMixedTextAndImages(source);
	const textParts: string[] = [];
	const images: ContentBlock[] = [];

	for (const piece of pieces) {
		if (piece.kind === "image") {
			images.push(piece);
		} else if (piece.content) {
			textParts.push(piece.content.replace(/\n+/g, " "));
		}
	}

	let text = textParts.join(" ").trim();
	if (item.task) {
		const marker = item.checked ? "☑ " : "☐ ";
		text = `${marker}${text.replace(/^\[[ xX]\]\s*/, "")}`;
	}

	return { text, images };
}

function extractTableCellText(cell: { text?: string } | string): string {
	const raw = typeof cell === "string" ? cell : (cell.text ?? "");
	return cleanInlineText(raw.replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1"));
}

export function parseMarkdownToBlocks(
	markdown: string,
	fallbackTitle = "技术干货笔记",
): ParsedCardMarkdown {
	const normalized = (markdown || "")
		.replace(/\r\n/g, "\n")
		.replace(/^[ \t]*(?:\+{3,}|<!--\s*pagebreak\s*-->)[ \t]*$/gim, `\n\n${PAGE_BREAK_MARKER}\n\n`);
	const tokens = marked.lexer(normalized) as Token[];

	let coverTitle = "";
	const blocks: ContentBlock[] = [];

	for (const token of tokens) {
		switch (token.type) {
			case "space":
			case "def":
				break;

			case "html": {
				const htmlToken = token as Tokens.HTML;
				blocks.push(...extractImagesFromHtml(htmlToken.raw || htmlToken.text || ""));
				break;
			}

			case "heading": {
				const headingToken = token as Tokens.Heading;
				const text = cleanInlineText(headingToken.text);
				if (!text) break;
				// First H1 acts as fallback cover title; all subsequent headings remain 1:1 in-flow.
				if (headingToken.depth === 1 && !coverTitle) {
					coverTitle = text;
					break;
				}
				blocks.push({
					kind: "heading",
					level: Math.min(4, Math.max(2, headingToken.depth)),
					content: text,
					estimatedHeight: 0,
				});
				break;
			}

			case "blockquote": {
				const quoteToken = token as Tokens.Blockquote;
				const mixed = splitMixedTextAndImages(quoteToken.text);
				for (const item of mixed) {
					if (item.kind === "image") {
						blocks.push(item);
					} else if (item.content) {
						blocks.push({
							kind: "blockquote",
							content: item.content,
							estimatedHeight: 0,
						});
					}
				}
				break;
			}

			case "paragraph": {
				const paraToken = token as Tokens.Paragraph;
				if (paraToken.text.trim() === PAGE_BREAK_MARKER) {
					blocks.push({
						kind: "page-break",
						content: "+++",
						estimatedHeight: 0,
					});
					break;
				}
				blocks.push(...splitMixedTextAndImages(paraToken.text));
				break;
			}

			case "list": {
				const listToken = token as Tokens.List;
				const startNum = typeof listToken.start === "number" && Number.isFinite(listToken.start)
					? listToken.start
					: 1;
				const items: string[] = [];
				const trailingImages: ContentBlock[] = [];
				for (const rawItem of listToken.items) {
					const parsedItem = extractListItemParts(rawItem);
					if (parsedItem.text) items.push(parsedItem.text);
					trailingImages.push(...parsedItem.images);
				}
				if (items.length > 0) {
					blocks.push({
						kind: "list",
						ordered: Boolean(listToken.ordered),
						orderedStart: startNum,
						items,
						content: items.join("\n"),
						estimatedHeight: 0,
					});
				}
				blocks.push(...trailingImages);
				break;
			}

			case "code": {
				const codeToken = token as Tokens.Code;
				const content = codeToken.text.replace(/\r\n/g, "\n");
				if (!content.trim()) break;
				blocks.push({
					kind: "code",
					lang: codeToken.lang || "",
					content,
					estimatedHeight: 0,
				});
				break;
			}

			case "table": {
				const tableToken = token as Tokens.Table;
				const headers = (tableToken.header ?? []).map(extractTableCellText);
				const rows = (tableToken.rows ?? []).map((row) => row.map(extractTableCellText));
				if (headers.length === 0 && rows.length === 0) break;
				blocks.push({
					kind: "table",
					headers,
					rows,
					content: [headers.join(" | "), ...rows.map((r) => r.join(" | "))].join("\n"),
					estimatedHeight: 0,
				});
				break;
			}

			case "hr": {
				blocks.push({
					kind: "thematic-break",
					content: "---",
					estimatedHeight: 0,
				});
				break;
			}

			default:
				break;
		}
	}

	return {
		coverTitle: coverTitle || fallbackTitle.trim() || "技术干货笔记",
		coverSubtitle: "",
		blocks,
	};
}
