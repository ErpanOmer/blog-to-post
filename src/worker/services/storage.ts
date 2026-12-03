import type { Env } from "@/worker/types";
import { getStoredText, isUnifiedStorage, putStoredText } from "@/worker/db/app-storage";

export async function saveDraft(env: Env, id: string, content: string) {
	const key = `drafts/${id}.md`;
	if (await isUnifiedStorage(env.DB)) {
		if (await getStoredText(env.DB, "r2", key) !== content) {
			await putStoredText(env.DB, "r2", key, content, { metadata: { httpMetadata: { contentType: "text/markdown; charset=utf-8" } } });
		}
	} else {
		await env.DRAFTS.put(key, content, {
			httpMetadata: { contentType: "text/markdown; charset=utf-8" },
		});
	}
	return key;
}

export async function savePublished(env: Env, id: string, content: string) {
	const key = `published/${id}.md`;
	if (await isUnifiedStorage(env.DB)) {
		await putStoredText(env.DB, "r2", key, content, { metadata: { httpMetadata: { contentType: "text/markdown; charset=utf-8" } } });
	} else {
		await env.DRAFTS.put(key, content, {
			httpMetadata: { contentType: "text/markdown; charset=utf-8" },
		});
	}
	return key;
}

export async function getDraft(env: Env, id: string) {
	const key = `drafts/${id}.md`;
	if (await isUnifiedStorage(env.DB)) return getStoredText(env.DB, "r2", key);
	const object = await env.DRAFTS.get(key);
	return object ? await object.text() : null;
}
