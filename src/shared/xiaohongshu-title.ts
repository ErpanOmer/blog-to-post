export const XIAOHONGSHU_MAX_TITLE_LENGTH = 20;

const ASCII_WORD_CHAR_RE = /[A-Za-z0-9_-]/;
const DANGLING_SUFFIX_RE = /[\s,，、：:；;—\-/|（([【《「『]+$/;

export function countXiaohongshuTitleChars(text: string): number {
	return Array.from((text || "").trim()).length;
}

/**
 * Safely shortens a Xiaohongshu title to at most `maxLen` Unicode code points
 * without slicing in the middle of an ASCII/English word or leaving dangling
 * punctuation at the end.
 */
export function shortenXiaohongshuTitle(
	rawTitle: string,
	maxLen = XIAOHONGSHU_MAX_TITLE_LENGTH,
): string {
	const cleaned = (rawTitle || "")
		.replace(/^#+\s*/, "")
		.replace(/\s+/g, " ")
		.trim();
	if (!cleaned) return "";

	const chars = Array.from(cleaned);
	if (chars.length <= maxLen) return cleaned;

	let cut = maxLen;
	// Avoid chopping mid-word inside English/ASCII tokens like "Team Leader" -> "T".
	if (
		cut > 0
		&& cut < chars.length
		&& ASCII_WORD_CHAR_RE.test(chars[cut - 1])
		&& ASCII_WORD_CHAR_RE.test(chars[cut])
	) {
		while (cut > 0 && ASCII_WORD_CHAR_RE.test(chars[cut - 1])) {
			cut -= 1;
		}
	}

	const candidate = chars.slice(0, cut).join("").replace(DANGLING_SUFFIX_RE, "").trim();
	if (candidate.length > 0) {
		return candidate;
	}

	return chars.slice(0, maxLen).join("").trim();
}

/**
 * Strips all Markdown and HTML image elements completely so neither broken
 * images nor raw alt-text filenames appear in generated 3:4 cards.
 */
export function stripImagesFromMarkdown(markdown: string): string {
	return (markdown || "")
		.replace(/\r\n/g, "\n")
		// Linked images: [![alt](img-url)](link-url)
		.replace(/\[!\[[^\]]*\]\([^)\n]*\)\]\([^)\n]*\)/g, "")
		// Inline images with angle-bracket URLs or optional title: ![alt](<url> "title")
		.replace(/!\[[^\]]*\]\((?:<[^>]*>|[^()\s]+)(?:\s+["'][^"']*["'])?\)/g, "")
		// Fallback inline images with spaces/special chars inside URL
		.replace(/!\[[^\]]*\]\([^)\n]*\)/g, "")
		// Reference-style images: ![alt][ref]
		.replace(/!\[[^\]]*\]\[[^\]]*\]/g, "")
		// HTML <figure> blocks containing <img>
		.replace(/<figure\b[^>]*>[\s\S]*?<img\b[^>]*>[\s\S]*?<\/figure>/gi, "")
		// HTML <picture> blocks
		.replace(/<picture\b[^>]*>[\s\S]*?<\/picture>/gi, "")
		// Standalone HTML <img> tags
		.replace(/<img\b[^>]*\/?>/gi, "")
		.replace(/[ \t]+\n/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}
