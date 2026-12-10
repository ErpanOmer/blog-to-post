import { toJpeg } from "html-to-image";
import { XIAOHONGSHU_CARD_FORMAT } from "./types";

export interface SlideExportOptions {
	width?: number;
	height?: number;
	quality?: number;
	pixelRatio?: number;
}

const IMAGE_READY_TIMEOUT_MS = 10_000;

async function waitForSingleImage(img: HTMLImageElement): Promise<void> {
	if (!img.complete) {
		await new Promise<void>((resolve) => {
			let settled = false;
			const finish = () => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				img.removeEventListener("load", finish);
				img.removeEventListener("error", finish);
				resolve();
			};
			const timer = setTimeout(finish, IMAGE_READY_TIMEOUT_MS);
			img.addEventListener("load", finish, { once: true });
			img.addEventListener("error", finish, { once: true });
		});
	}
	if (img.complete && img.naturalWidth > 0 && typeof img.decode === "function") {
		await img.decode().catch(() => undefined);
	}
}

async function waitForElementMediaReady(element: HTMLElement): Promise<void> {
	if (typeof document !== "undefined" && document.fonts?.ready) {
		await document.fonts.ready.catch(() => undefined);
	}
	const images = Array.from(element.querySelectorAll("img"));
	if (images.length > 0) {
		await Promise.all(images.map(waitForSingleImage));
	}
}

export async function exportSlideElementToJpeg(
	element: HTMLElement,
	options: SlideExportOptions = {},
): Promise<string> {
	const width = options.width ?? XIAOHONGSHU_CARD_FORMAT.width;
	const height = options.height ?? XIAOHONGSHU_CARD_FORMAT.height;
	const quality = options.quality ?? 0.9;
	const pixelRatio = options.pixelRatio ?? 1;

	await waitForElementMediaReady(element);

	const commonOptions = {
		width,
		height,
		pixelRatio,
		quality,
		cacheBust: false,
		skipAutoScale: true,
		fetchRequestInit: {
			credentials: "same-origin" as RequestCredentials,
		},
		style: {
			transform: "none",
			transformOrigin: "top left",
		},
	};

	try {
		return await toJpeg(element, {
			...commonOptions,
			// Skip only broken/unloaded <img> nodes so valid proxied images always export.
			filter: (node) => !(node instanceof HTMLImageElement && (!node.complete || node.naturalWidth === 0)),
		});
	} catch {
		// Last-resort fallback if canvas export still throws on an unexpected image.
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
