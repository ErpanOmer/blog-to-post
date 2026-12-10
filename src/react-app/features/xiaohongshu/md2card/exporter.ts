import { toJpeg } from "html-to-image";
import { XIAOHONGSHU_CARD_FORMAT } from "./types";

export interface SlideExportOptions {
	width?: number;
	height?: number;
	quality?: number;
	pixelRatio?: number;
}

export async function exportSlideElementToJpeg(
	element: HTMLElement,
	options: SlideExportOptions = {},
): Promise<string> {
	const width = options.width ?? XIAOHONGSHU_CARD_FORMAT.width;
	const height = options.height ?? XIAOHONGSHU_CARD_FORMAT.height;
	const quality = options.quality ?? 0.88;
	const pixelRatio = options.pixelRatio ?? 1;

	const commonOptions = {
		width,
		height,
		pixelRatio,
		quality,
		cacheBust: true,
		skipAutoScale: true,
		style: {
			transform: "none",
			transformOrigin: "top left",
		},
	};

	try {
		return await toJpeg(element, commonOptions);
	} catch {
		// Retry filtering out external <img> nodes in case an un-CORS'd image tainted canvas export.
		return await toJpeg(element, {
			...commonOptions,
			filter: (node) => !(node instanceof HTMLImageElement),
		});
	}
}

export function downloadCardDataUrl(dataUrl: string, filename: string): void {
	const link = document.createElement("a");
	link.download = filename;
	link.href = dataUrl;
	link.click();
}
