import { Hono } from "hono";
import type { Env } from "@/worker/types";

const app = new Hono<{ Bindings: Env }>();

app.all("/*", async (c) => {
	const control = c.env.BACKUP_CONTROL;
	if (!control) return c.json({ message: "当前运行环境未启用备份服务" }, 503);
	if (c.req.method !== "GET") {
		const origin = c.req.header("origin");
		try {
			const parsed = new URL(origin ?? "");
			if (parsed.host !== new URL(c.req.url).host || (c.env.ENVIRONMENT === "production" && parsed.protocol !== "https:")) {
				return c.json({ message: "请求来源无效" }, 403);
			}
		} catch {
			return c.json({ message: "请求来源无效" }, 403);
		}
	}
	const url = new URL(c.req.url);
	const path = url.pathname.replace(/^\/api\/backup/, "") || "/";
	const response = await control.fetch(`http://backup-control${path}${url.search}`, {
		method: c.req.method,
		headers: { "Content-Type": "application/json" },
		body: c.req.method === "GET" ? undefined : await c.req.text(),
	});
	return new Response(response.body, { status: response.status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
});

export default app;
