import { resolveImageMimeTypeFromBlob } from "@/worker/utils/media/image";

const MAX_PROXY_IMAGE_BYTES = 10 * 1024 * 1024;
const PROXY_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 3;

const ALLOWED_IMAGE_MIMES = new Set([
	"image/jpeg",
	"image/png",
	"image/webp",
	"image/gif",
	"image/bmp",
	"image/svg+xml",
]);

const BLOCKED_EXACT_HOSTS = new Set([
	"localhost",
	"localhost.localdomain",
	"xhs-browser",
	"metadata.google.internal",
	"metadata.goog",
]);

export class ProxyImageValidationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ProxyImageValidationError";
	}
}

function isBlockedIpv4(host: string): boolean {
	const match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
	if (!match) return false;
	const octets = match.slice(1).map((n) => Number.parseInt(n, 10));
	if (octets.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;

	const [a, b] = octets;
	if (a === 0) return true; // 0.0.0.0/8
	if (a === 10) return true; // 10.0.0.0/8
	if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
	if (a === 127) return true; // 127.0.0.0/8 loopback
	if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
	if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
	if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
	if (a >= 224) return true; // multicast / reserved
	return false;
}

function isBlockedIpv6(host: string): boolean {
	if (!host.includes(":")) return false;
	const clean = host.replace(/^\[|\]$/g, "").toLowerCase();
	if (clean === "::" || clean === "::1" || clean === "0:0:0:0:0:0:0:1") return true;
	if (clean.startsWith("fe80:") || clean.startsWith("fc") || clean.startsWith("fd")) return true;
	if (clean.startsWith("::ffff:")) {
		const mapped = clean.slice("::ffff:".length);
		if (isBlockedIpv4(mapped)) return true;
		// Also block hex-encoded IPv4 mapped addresses like ::ffff:7f00:1
		if (/^[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(mapped)) return true;
	}
	return false;
}

export function validateProxyImageUrl(rawUrl: string): URL {
	const trimmed = (rawUrl || "").trim();
	if (!trimmed) {
		throw new ProxyImageValidationError("Missing image url parameter");
	}
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		throw new ProxyImageValidationError("Invalid image URL");
	}

	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new ProxyImageValidationError(`Unsupported image protocol: ${parsed.protocol}`);
	}
	if (parsed.username || parsed.password) {
		throw new ProxyImageValidationError("Image URL with embedded credentials is not allowed");
	}

	const host = parsed.hostname.toLowerCase();
	if (!host) {
		throw new ProxyImageValidationError("Image URL hostname is empty");
	}
	if (
		BLOCKED_EXACT_HOSTS.has(host)
		|| host.endsWith(".localhost")
		|| host.endsWith(".local")
		|| host.endsWith(".internal")
		|| isBlockedIpv4(host)
		|| isBlockedIpv6(host)
	) {
		throw new ProxyImageValidationError("Target host is not allowed for image proxying");
	}

	return parsed;
}

function buildJsdelivrMirrorCandidates(url: URL): URL[] {
	if (url.hostname.toLowerCase() !== "cdn.jsdelivr.net" || !url.pathname.startsWith("/gh/")) {
		return [url];
	}
	const candidates = [url];
	for (const mirrorHost of ["gcore.jsdelivr.net", "fastly.jsdelivr.net"]) {
		const mirror = new URL(url.toString());
		mirror.hostname = mirrorHost;
		candidates.push(mirror);
	}
	return candidates;
}

async function fetchWithValidatedRedirects(
	startUrl: URL,
	fetchFn: typeof fetch,
): Promise<Response> {
	let currentUrl = startUrl;
	for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), PROXY_TIMEOUT_MS);
		try {
			const response = await fetchFn(currentUrl.toString(), {
				method: "GET",
				redirect: "manual",
				signal: controller.signal,
				headers: {
					accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
					"user-agent": "Mozilla/5.0 (compatible; BlogToPostCardProxy/1.0)",
				},
			});

			if (response.status >= 300 && response.status < 400) {
				const location = response.headers.get("location");
				if (!location) {
					throw new Error(`Redirect response (HTTP ${response.status}) missing Location header`);
				}
				if (hop === MAX_REDIRECTS) {
					throw new Error("Too many image redirects");
				}
				const resolvedNext = new URL(location, currentUrl).toString();
				currentUrl = validateProxyImageUrl(resolvedNext);
				continue;
			}

			return response;
		} finally {
			clearTimeout(timer);
		}
	}
	throw new Error("Too many image redirects");
}

export async function fetchProxiedCardImage(
	rawUrl: string,
	fetchFn: typeof fetch = (input, init) => fetch(input, init),
): Promise<{ bytes: Uint8Array; mimeType: string }> {
	const validated = validateProxyImageUrl(rawUrl);
	const candidates = buildJsdelivrMirrorCandidates(validated);

	let lastError: unknown = null;
	for (const candidate of candidates) {
		try {
			const response = await fetchWithValidatedRedirects(candidate, fetchFn);
			if (!response.ok) {
				throw new Error(`Upstream image returned HTTP ${response.status}`);
			}

			const contentLength = Number.parseInt(response.headers.get("content-length") || "", 10);
			if (Number.isFinite(contentLength) && contentLength > MAX_PROXY_IMAGE_BYTES) {
				throw new Error("Image exceeds 10MB proxy limit");
			}

			const buffer = await response.arrayBuffer();
			if (buffer.byteLength === 0) {
				throw new Error("Image response body is empty");
			}
			if (buffer.byteLength > MAX_PROXY_IMAGE_BYTES) {
				throw new Error("Image exceeds 10MB proxy limit");
			}

			const reported = (response.headers.get("content-type") || "").split(";")[0]?.trim().toLowerCase() ?? "";
			const sniffBlob = new Blob([buffer], { type: "application/octet-stream" });
			let detectedMime = await resolveImageMimeTypeFromBlob(sniffBlob);

			if (detectedMime === "application/octet-stream" && reported === "image/svg+xml") {
				const prefix = new TextDecoder().decode(buffer.slice(0, Math.min(buffer.byteLength, 1024))).trimStart();
				if (/^(?:<\?xml[^>]*>\s*)?<svg\b/i.test(prefix)) {
					detectedMime = "image/svg+xml";
				}
			}

			if (detectedMime === "image/jpg") {
				detectedMime = "image/jpeg";
			}

			if (!ALLOWED_IMAGE_MIMES.has(detectedMime)) {
				throw new Error(`Unsupported proxied image MIME: ${detectedMime || reported || "unknown"}`);
			}

			return {
				bytes: new Uint8Array(buffer),
				mimeType: detectedMime,
			};
		} catch (error) {
			if (error instanceof ProxyImageValidationError) {
				throw error;
			}
			lastError = error;
		}
	}

	throw lastError instanceof Error ? lastError : new Error("Failed to fetch proxied image");
}
