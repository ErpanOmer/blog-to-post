import { marked, type Token, type Tokens } from "marked";
import { stripImagesFromMarkdown } from "@/shared/xiaohongshu-title";
import type { ContentBlock } from "./types";

export interface ParsedCardMarkdown {
	coverTitle: string;
	coverSubtitle: string;
	blocks: ContentBlock[];
}

const PAGE_BREAK_MARKER = "__MD2CARD_EXPLICIT_PAGE_BREAK__";

function cleanInlineText(raw: string): string {
	return stripImagesFromMarkdown(raw)
		.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
		.replace(/<[^>]+>/g, "")
		.replace(/\s+\n/g, "\n")
		.trim();
}

function extractListItemText(item: Tokens.ListItem): string {
	if (item.text) {
		return cleanInlineText(item.text.replace(/\n+/g, " "));
	}
	return cleanInlineText(item.raw.replace(/^[-*+\d.)\s]+/, ""));
}

function extractTableCellText(cell: { text?: string } | string): string {
	if (typeof cell === "string") return cleanInlineText(cell);
	return cleanInlineText(cell.text ?? "");
}

export function parseMarkdownToBlocks(
	markdown: string,
	fallbackTitle = "技术干货笔记",
): ParsedCardMarkdown {
	const normalized = stripImagesFromMarkdown(markdown || "")
		.replace(/^[ \t]*(?:\+{3,}|<!--\s*pagebreak\s*-->)[ \t]*$/gim, `\n\n${PAGE_BREAK_MARKER}\n\n`);
	const tokens = marked.lexer(normalized) as Token[];

	let coverTitle = "";
	const blocks: ContentBlock[] = [];

	for (const token of tokens) {
		switch (token.type) {
			case "space":
			case "def":
			case "html":
			case "image":
				break;

			case "heading": {
				const headingToken = token as Tokens.Heading;
				const text = cleanInlineText(headingToken.text);
				if (!text) break;
				// Consume only the first H1 as coverTitle; all other headings stay in 1:1 sequential flow.
				if (headingToken.depth === 1 && !coverTitle) {
					coverTitle = text;
					break;
				}
				blocks.push({
					kind: "heading",
					level: Math.min(3, Math.max(2, headingToken.depth)),
					content: text,
					estimatedHeight: 0,
				});
				break;
			}

			case "blockquote": {
				const quoteToken = token as Tokens.Blockquote;
				const text = cleanInlineText(quoteToken.text);
				if (!text) break;
				blocks.push({
					kind: "blockquote",
					content: text,
					estimatedHeight: 0,
				});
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
				const text = cleanInlineText(paraToken.text);
				if (!text) break;
				blocks.push({
					kind: "paragraph",
					content: text,
					estimatedHeight: 0,
				});
				break;
			}

			case "list": {
				const listToken = token as Tokens.List;
				const items = listToken.items
					.map(extractListItemText)
					.filter(Boolean);
				if (items.length === 0) break;
				const startNum = typeof listToken.start === "number" && Number.isFinite(listToken.start)
					? listToken.start
					: 1;
				blocks.push({
					kind: "list",
					ordered: Boolean(listToken.ordered),
					orderedStart: startNum,
					items,
					content: items.join("\n"),
					estimatedHeight: 0,
				});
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
