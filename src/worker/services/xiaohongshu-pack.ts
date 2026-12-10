import type {
	XiaohongshuCardFontSize,
	XiaohongshuCardPack,
	XiaohongshuCardThemeId,
} from "@/shared/types";
import type { Env } from "@/worker/types";
import {
	deleteStoredEntry,
	getAppValue,
	getStoredBytes,
	isUnifiedStorage,
	putAppValue,
	putStoredBytes,
} from "@/worker/db/app-storage";
import {
	XIAOHONGSHU_MAX_TITLE_LENGTH,
	shortenXiaohongshuTitle,
	stripImagesFromMarkdown,
} from "@/shared/xiaohongshu-title";

const XHS_PACK_KEY_PREFIX = "xhs:pack:";
const XHS_CARD_KEY_PREFIX = "xhs:card:";
const MAX_XHS_CARDS = 18;
const MAX_XHS_CARD_BYTES = 8 * 1024 * 1024;
const VALID_THEMES = new Set<XiaohongshuCardThemeId>([
	"editorial",
	"minimal-mono",
	"fresh-notes",
	"tech-pulse",
]);
const VALID_FONT_SIZES = new Set<XiaohongshuCardFontSize>(["sm", "md", "lg"]);

interface StoredXiaohongshuPackMeta {
	articleId: string;
	title: string;
	body: string;
	tags: string[];
	cardMarkdown: string;
	themeId: XiaohongshuCardThemeId;
	fontSize: XiaohongshuCardFontSize;
	sourceMode: "md2card" | "article_images";
	cardCount: number;
	updatedAt: number;
}

export interface SaveXiaohongshuPackInput {
	title: string;
	body: string;
	tags?: string[];
	cardMarkdown: string;
	themeId?: XiaohongshuCardThemeId;
	fontSize?: XiaohongshuCardFontSize;
	sourceMode?: "md2card" | "article_images";
	cardImagesBase64?: string[];
}

export interface DefaultXiaohongshuMeta {
	title: string;
	body: string;
	tags: string[];
	cardMarkdown: string;
}

export function trimToCodePoints(text: string, maxLength: number): string {
	const chars = Array.from(text.trim());
	if (chars.length <= maxLength) return chars.join("");
	return chars.slice(0, maxLength).join("");
}

function stripMarkdownForCaption(markdown: string): string {
	return stripImagesFromMarkdown(markdown)
		.replace(/```[\s\S]*?```/g, "")
		.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
		.replace(/<[^>]+>/g, "")
		.replace(/^#{1,6}\s+/gm, "")
		.replace(/[*_`~>]/g, "")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

function normalizeTags(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	const seen = new Set<string>();
	const tags: string[] = [];
	for (const item of raw) {
		const cleaned = String(item ?? "").replace(/^#+/, "").trim();
		if (!cleaned || seen.has(cleaned)) continue;
		seen.add(cleaned);
		tags.push(trimToCodePoints(cleaned, 20));
		if (tags.length >= 8) break;
	}
	return tags;
}

function normalizeThemeId(value: unknown): XiaohongshuCardThemeId {
	return typeof value === "string" && VALID_THEMES.has(value as XiaohongshuCardThemeId)
		? (value as XiaohongshuCardThemeId)
		: "editorial";
}

function normalizeFontSize(value: unknown): XiaohongshuCardFontSize {
	return typeof value === "string" && VALID_FONT_SIZES.has(value as XiaohongshuCardFontSize)
		? (value as XiaohongshuCardFontSize)
		: "md";
}

function normalizeSourceMode(value: unknown): "md2card" | "article_images" {
	return value === "article_images" ? "article_images" : "md2card";
}

function buildDefaultCardMarkdown(title: string, content: string, summary?: string | null): string {
	const normalizedContent = (content || "").replace(/\r\n/g, "\n").trim();
	if (/^#\s+/m.test(normalizedContent)) {
		return normalizedContent;
	}
	const parts = [`# ${title.trim() || "技术干货笔记"}`];
	if (normalizedContent) {
		parts.push(normalizedContent);
	} else if (summary?.trim()) {
		parts.push(summary.trim());
	}
	return parts.join("\n\n");
}

export function buildDefaultXiaohongshuMeta(input: {
	title: string;
	content: string;
	summary?: string | null;
	tags?: string[] | null;
}): DefaultXiaohongshuMeta {
	const rawTitle = input.title?.trim() || "技术干货分享";
	const title = shortenXiaohongshuTitle(rawTitle, XIAOHONGSHU_MAX_TITLE_LENGTH);
	const plainBody = stripMarkdownForCaption(input.content || "");
	const summaryPart = input.summary?.trim() || "";
	const combinedBody = summaryPart && !plainBody.startsWith(summaryPart)
		? `${summaryPart}\n\n${plainBody}`
		: (plainBody || summaryPart || rawTitle);

	return {
		title,
		body: trimToCodePoints(combinedBody, 850),
		tags: normalizeTags(input.tags ?? []),
		cardMarkdown: buildDefaultCardMarkdown(rawTitle, input.content || "", input.summary),
	};
}

function sniffImageMimeType(bytes: Uint8Array): string | null {
	if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
		return "image/jpeg";
	}
	if (
		bytes.length >= 8
		&& bytes[0] === 0x89
		&& bytes[1] === 0x50
		&& bytes[2] === 0x4e
		&& bytes[3] === 0x47
	) {
		return "image/png";
	}
	if (
		bytes.length >= 12
		&& bytes[0] === 0x52
		&& bytes[1] === 0x49
		&& bytes[2] === 0x46
		&& bytes[3] === 0x46
		&& bytes[8] === 0x57
		&& bytes[9] === 0x45
		&& bytes[10] === 0x42
		&& bytes[11] === 0x50
	) {
		return "image/webp";
	}
	return null;
}

function decodeBase64DataUrl(dataUrl: string): { bytes: Uint8Array; mimeType: string } {
	const match = dataUrl.trim().match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
	if (!match) {
		throw new Error("卡片图片格式无效，仅支持 JPEG / PNG / WebP Base64 Data URL");
	}
	const binary = atob(match[2].replace(/\s+/g, ""));
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) {
		bytes[i] = binary.charCodeAt(i);
	}
	if (bytes.length === 0 || bytes.length > MAX_XHS_CARD_BYTES) {
		throw new Error(`单张卡片图片大小超出限制（最大 ${Math.round(MAX_XHS_CARD_BYTES / (1024 * 1024))}MB）`);
	}
	const detectedMime = sniffImageMimeType(bytes);
	if (!detectedMime) {
		throw new Error("卡片图片内容校验失败，不是有效的 JPEG/PNG/WebP 图片");
	}
	return { bytes, mimeType: detectedMime };
}

function cardStorageKey(articleId: string, index: number): string {
	return `${XHS_CARD_KEY_PREFIX}${articleId}:${index}`;
}

function packStorageKey(articleId: string): string {
	return `${XHS_PACK_KEY_PREFIX}${articleId}`;
}

async function putCardBinary(env: Env, key: string, bytes: Uint8Array, mimeType: string): Promise<void> {
	if (await isUnifiedStorage(env.DB)) {
		await putStoredBytes(env.DB, "r2", key, bytes, { metadata: { mimeType } });
		return;
	}
	await env.DRAFTS.put(key, bytes, {
		httpMetadata: { contentType: mimeType },
	});
}

async function getCardBinary(env: Env, key: string): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
	let bytes: Uint8Array | null = null;
	if (await isUnifiedStorage(env.DB)) {
		bytes = await getStoredBytes(env.DB, "r2", key);
	} else {
		const obj = await env.DRAFTS.get(key);
		if (obj) {
			bytes = new Uint8Array(await obj.arrayBuffer());
		}
	}
	if (!bytes || bytes.length === 0) return null;
	const mimeType = sniffImageMimeType(bytes) ?? "image/jpeg";
	return { bytes, mimeType };
}

async function deleteCardBinary(env: Env, key: string): Promise<void> {
	if (await isUnifiedStorage(env.DB)) {
		await deleteStoredEntry(env.DB, "r2", key);
		return;
	}
	await env.DRAFTS.delete(key);
}

function hydratePack(meta: StoredXiaohongshuPackMeta): XiaohongshuCardPack {
	return {
		...meta,
		cardImageUrls: Array.from(
			{ length: meta.cardCount },
			(_, idx) => `/api/articles/${encodeURIComponent(meta.articleId)}/xiaohongshu-pack/cards/${idx}?v=${meta.updatedAt}`,
		),
	};
}

export async function getXiaohongshuPack(env: Env, articleId: string): Promise<XiaohongshuCardPack | null> {
	const raw = await getAppValue(env, packStorageKey(articleId));
	if (!raw) return null;
	try {
		const meta = JSON.parse(raw) as Partial<StoredXiaohongshuPackMeta>;
		if (!meta || typeof meta !== "object") return null;
		return hydratePack({
			articleId,
			title: typeof meta.title === "string" ? meta.title : "",
			body: typeof meta.body === "string" ? meta.body : "",
			tags: normalizeTags(meta.tags),
			cardMarkdown: typeof meta.cardMarkdown === "string" ? meta.cardMarkdown : "",
			themeId: normalizeThemeId(meta.themeId),
			fontSize: normalizeFontSize(meta.fontSize),
			sourceMode: normalizeSourceMode(meta.sourceMode),
			cardCount: Number.isFinite(meta.cardCount) && (meta.cardCount ?? 0) > 0
				? Math.min(MAX_XHS_CARDS, Math.floor(meta.cardCount!))
				: 0,
			updatedAt: Number.isFinite(meta.updatedAt) ? meta.updatedAt! : Date.now(),
		});
	} catch {
		return null;
	}
}

export async function saveXiaohongshuPack(
	env: Env,
	articleId: string,
	input: SaveXiaohongshuPackInput,
): Promise<XiaohongshuCardPack> {
	const existing = await getXiaohongshuPack(env, articleId);
	const previousCount = existing?.cardCount ?? 0;

	let cardCount = previousCount;
	if (Array.isArray(input.cardImagesBase64)) {
		if (input.cardImagesBase64.length > MAX_XHS_CARDS) {
			throw new Error(`小红书单篇笔记最多支持 ${MAX_XHS_CARDS} 张图片`);
		}
		const decoded = input.cardImagesBase64.map(decodeBase64DataUrl);
		for (let i = 0; i < decoded.length; i++) {
			await putCardBinary(env, cardStorageKey(articleId, i), decoded[i].bytes, decoded[i].mimeType);
		}
		for (let i = decoded.length; i < previousCount; i++) {
			await deleteCardBinary(env, cardStorageKey(articleId, i));
		}
		cardCount = decoded.length;
	}

	const meta: StoredXiaohongshuPackMeta = {
		articleId,
		title: shortenXiaohongshuTitle(input.title || "", XIAOHONGSHU_MAX_TITLE_LENGTH),
		body: trimToCodePoints(input.body || "", 1000),
		tags: normalizeTags(input.tags),
		cardMarkdown: (input.cardMarkdown || "").replace(/\r\n/g, "\n"),
		themeId: normalizeThemeId(input.themeId),
		fontSize: normalizeFontSize(input.fontSize),
		sourceMode: normalizeSourceMode(input.sourceMode),
		cardCount,
		updatedAt: Date.now(),
	};

	await putAppValue(env, packStorageKey(articleId), JSON.stringify(meta));
	return hydratePack(meta);
}

export async function getXiaohongshuCardImageBytes(
	env: Env,
	articleId: string,
	index: number,
): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
	if (!Number.isInteger(index) || index < 0 || index >= MAX_XHS_CARDS) {
		return null;
	}
	return await getCardBinary(env, cardStorageKey(articleId, index));
}

export async function deleteXiaohongshuPack(env: Env, articleId: string): Promise<void> {
	const existing = await getXiaohongshuPack(env, articleId);
	const count = existing?.cardCount ?? 0;
	for (let i = 0; i < count; i++) {
		await deleteCardBinary(env, cardStorageKey(articleId, i));
	}
	if (await isUnifiedStorage(env.DB)) {
		await deleteStoredEntry(env.DB, "kv", packStorageKey(articleId));
	} else if (env.PROMPTS) {
		await env.PROMPTS.delete(packStorageKey(articleId));
	}
}
