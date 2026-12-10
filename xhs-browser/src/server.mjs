import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { resolveChromiumExecutablePath } from './browser.mjs';
import { XhsBrowserError, publishNoteWithBrowser } from './publish.mjs';
import { cancelQrSession, closeAllQrSessions, createQrSession, pollQrSession } from './qrcode.mjs';

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number.parseInt(process.env.PORT || '18474', 10);
const API_KEY = (process.env.XHS_BROWSER_API_KEY || '').trim();
const MAX_BODY_BYTES = 64 * 1024 * 1024;

function sendJson(res, status, payload) {
	const body = JSON.stringify(payload);
	res.writeHead(status, {
		'content-type': 'application/json; charset=utf-8',
		'content-length': Buffer.byteLength(body),
	});
	res.end(body);
}

function isAuthorized(req) {
	if (!API_KEY) return true;
	const provided = String(req.headers['x-xhs-browser-token'] || '');
	const a = Buffer.from(provided);
	const b = Buffer.from(API_KEY);
	if (a.length !== b.length) return false;
	return timingSafeEqual(a, b);
}

async function readJsonBody(req) {
	const chunks = [];
	let total = 0;
	for await (const chunk of req) {
		total += chunk.length;
		if (total > MAX_BODY_BYTES) {
			throw new XhsBrowserError('请求体过大（超过 64MB 上限）', { code: 'PAYLOAD_TOO_LARGE', status: 413 });
		}
		chunks.push(chunk);
	}
	if (chunks.length === 0) return {};
	const text = Buffer.concat(chunks).toString('utf8');
	try {
		return JSON.parse(text);
	} catch {
		throw new XhsBrowserError('请求体不是有效的 JSON', { code: 'INVALID_JSON', status: 400 });
	}
}

const server = createServer(async (req, res) => {
	const method = (req.method || 'GET').toUpperCase();
	const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);

	if (method === 'GET' && url.pathname === '/healthz') {
		return sendJson(res, 200, {
			ok: true,
			service: 'xhs-browser',
			chromiumResolved: Boolean(resolveChromiumExecutablePath()),
		});
	}

	if (!isAuthorized(req)) {
		return sendJson(res, 401, { success: false, code: 'UNAUTHORIZED', message: 'Invalid x-xhs-browser-token' });
	}

	try {
		if (method === 'POST' && url.pathname === '/publish') {
			const payload = await readJsonBody(req);
			const result = await publishNoteWithBrowser(payload);
			return sendJson(res, 200, result);
		}

		if (method === 'POST' && url.pathname === '/qrcode/create') {
			const session = await createQrSession();
			return sendJson(res, 200, session);
		}

		const qrStatusMatch = url.pathname.match(/^\/qrcode\/([^/]+)\/status$/);
		if (method === 'GET' && qrStatusMatch) {
			const result = await pollQrSession(decodeURIComponent(qrStatusMatch[1]));
			return sendJson(res, 200, result);
		}

		const qrDeleteMatch = url.pathname.match(/^\/qrcode\/([^/]+)$/);
		if (method === 'DELETE' && qrDeleteMatch) {
			const closed = await cancelQrSession(decodeURIComponent(qrDeleteMatch[1]));
			return sendJson(res, 200, { success: true, closed });
		}

		return sendJson(res, 404, { success: false, code: 'NOT_FOUND', message: 'Route not found' });
	} catch (error) {
		if (error instanceof XhsBrowserError) {
			return sendJson(res, error.status, {
				success: false,
				code: error.code,
				message: error.message,
				traces: error.traces,
			});
		}
		return sendJson(res, 500, {
			success: false,
			code: 'INTERNAL_ERROR',
			message: error instanceof Error ? error.message : String(error),
		});
	}
});

server.listen(PORT, HOST, () => {
	console.log(`xhs-browser ready on http://${HOST}:${PORT} (chromium=${resolveChromiumExecutablePath() || 'playwright-default'})`);
});

async function shutdown() {
	await closeAllQrSessions().catch(() => {});
	server.close(() => process.exit(0));
}

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
