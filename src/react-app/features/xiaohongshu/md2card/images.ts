import { useEffect, useMemo, useState } from "react";
import type { ContentBlock, ImageDimensions, ImageDimensionsMap } from "./types";

const IMAGE_DIMENSION_CACHE = new Map<string, ImageDimensions>();

const FILENAME_EXT_RE = /\.(?:png|jpe?g|webp|gif|svg|bmp|avif|heic|tiff?)$/i;
const AUTO_FILENAME_PREFIX_RE = /^(?:image|img|screenshot|chatgpt\s+image|pasted\s+image|wechatimg|mmexport|wx_camera|微信图片|企业微信截图|截屏|截图)[\s_\-.0-9]*/i;
const PURE_ID_RE = /^[0-9a-f_-]{6,}$/i;

export function normalizeImageUrl(raw: string): string {
	let cleaned = (raw || "").trim();
	if (!cleaned) return "";
	if (cleaned.startsWith("<") && cleaned.endsWith(">")) {
		cleaned = cleaned.slice(1, -1).trim();
	}
	cleaned = cleaned.replace(/&amp;/g, "&");
	if (cleaned.startsWith("//")) {
		return `https:${cleaned}`;
	}
	return cleaned;
}

export function resolveCardImageSrc(rawUrl: string): string {
	const normalized = normalizeImageUrl(rawUrl);
	if (!normalized) return "";
	if (normalized.startsWith("data:image/") || normalized.startsWith("/") || normalized.startsWith("blob:")) {
		return normalized;
	}
	if (/^https?:\/\//i.test(normalized)) {
		return `/api/articles/xiaohongshu-image-proxy?url=${encodeURIComponent(normalized)}`;
	}
	return normalized;
}

export function isFilenameLikeAlt(alt: string): boolean {
	const trimmed = (alt || "").trim();
	if (!trimmed) return true;
	if (FILENAME_EXT_RE.test(trimmed)) return true;
	if (AUTO_FILENAME_PREFIX_RE.test(trimmed)) return true;
	if (PURE_ID_RE.test(trimmed)) return true;
	return false;
}

/**
 * Shared exact image display box calculator used by both the paginator
 * estimator and SlideRenderer so rendered <img> height matches pagination 1:1.
 */
export function computeImageBoxSize(
	naturalWidth: number,
	naturalHeight: number,
	maxWidth: number,
	maxHeight: number,
): { width: number; height: number } {
	if (
		!Number.isFinite(naturalWidth)
		|| !Number.isFinite(naturalHeight)
		|| naturalWidth <= 0
		|| naturalHeight <= 0
	) {
		const fallbackWidth = Math.max(120, Math.round(maxWidth));
		const fallbackHeight = Math.min(maxHeight, Math.round((fallbackWidth * 9) / 16));
		return { width: fallbackWidth, height: fallbackHeight };
	}

	// On a 1242px retina-scale book card, allow moderate screenshots (e.g. 600-900px)
	// to scale up cleanly to fill reading width without blowing up tiny icons.
	const maxUpscale = naturalWidth < 260 ? 1.4 : naturalWidth < 520 ? 1.6 : 2.0;
	const scaleByWidth = maxWidth / naturalWidth;
	const scaleByHeight = maxHeight / naturalHeight;
	const scale = Math.min(scaleByWidth, scaleByHeight, maxUpscale);

	return {
		width: Math.max(48, Math.min(maxWidth, Math.round(naturalWidth * scale))),
		height: Math.max(48, Math.min(maxHeight, Math.round(naturalHeight * scale))),
	};
}

export function extractImageUrlsFromBlocks(blocks: ContentBlock[]): string[] {
	const urls: string[] = [];
	const seen = new Set<string>();
	for (const block of blocks) {
		if (block.kind !== "image" || !block.src) continue;
		const normalized = normalizeImageUrl(block.src);
		if (!normalized || seen.has(normalized)) continue;
		seen.add(normalized);
		urls.push(normalized);
	}
	return urls;
}

export function useCardImageDimensions(rawUrls: string[]): {
	dimensions: ImageDimensionsMap;
	loadingCount: number;
	failedCount: number;
} {
	const urlKey = rawUrls.join("\n");
	const uniqueUrls = useMemo(
		() => (urlKey ? urlKey.split("\n").filter(Boolean) : []),
		[urlKey],
	);

	const [version, setVersion] = useState(0);

	useEffect(() => {
		if (uniqueUrls.length === 0) return;
		const pendingUrls = uniqueUrls.filter((url) => !IMAGE_DIMENSION_CACHE.has(url));
		if (pendingUrls.length === 0) return;

		let cancelled = false;
		const activeImages: HTMLImageElement[] = [];

		for (const rawUrl of pendingUrls) {
			const proxied = resolveCardImageSrc(rawUrl);
			if (!proxied) {
				IMAGE_DIMENSION_CACHE.set(rawUrl, { width: 0, height: 0, failed: true });
				continue;
			}
			const img = new Image();
			activeImages.push(img);
			img.onload = () => {
				if (img.naturalWidth > 0 && img.naturalHeight > 0) {
					IMAGE_DIMENSION_CACHE.set(rawUrl, {
						width: img.naturalWidth,
						height: img.naturalHeight,
					});
				} else {
					IMAGE_DIMENSION_CACHE.set(rawUrl, { width: 0, height: 0, failed: true });
				}
				if (!cancelled) {
					setVersion((v) => v + 1);
				}
			};
			img.onerror = () => {
				IMAGE_DIMENSION_CACHE.set(rawUrl, { width: 0, height: 0, failed: true });
				if (!cancelled) {
					setVersion((v) => v + 1);
				}
			};
			img.src = proxied;
		}

		return () => {
			cancelled = true;
			for (const img of activeImages) {
				img.onload = null;
				img.onerror = null;
			}
		};
	}, [uniqueUrls]);

	return useMemo(() => {
		// Read `version` so memo refreshes whenever cached dimensions arrive.
		void version;
		const dimensions: ImageDimensionsMap = {};
		let loadingCount = 0;
		let failedCount = 0;
		for (const url of uniqueUrls) {
			const cached = IMAGE_DIMENSION_CACHE.get(url);
			if (!cached) {
				loadingCount += 1;
			} else {
				dimensions[url] = cached;
				if (cached.failed) failedCount += 1;
			}
		}
		return { dimensions, loadingCount, failedCount };
	}, [uniqueUrls, version]);
}
