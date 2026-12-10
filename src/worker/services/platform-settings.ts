import { getAppValue, putAppValue } from "@/worker/db/app-storage";
import type { Env } from "@/worker/types";
import type { PlatformPublishSettingsMap, PublishablePlatformType } from "@/shared/types";
import {
	createDefaultPlatformPublishSetting,
	normalizePlatformPublishSettings,
} from "@/shared/platform-settings";
import xiaohongshuPromptRaw from "@/worker/prompts/xiaohongshu.prompt.txt?raw";

const PLATFORM_PUBLISH_SETTINGS_KV_KEY = "settings:platform-publish";
const DEFAULT_XIAOHONGSHU_PROMPT = xiaohongshuPromptRaw.trim();

function attachDefaultPrompts(settings: PlatformPublishSettingsMap): PlatformPublishSettingsMap {
	return {
		...settings,
		xiaohongshu: {
			...settings.xiaohongshu,
			defaultAiPrompt: DEFAULT_XIAOHONGSHU_PROMPT,
		},
	};
}

function sanitizeForStorage(settings: PlatformPublishSettingsMap): PlatformPublishSettingsMap {
	const cleaned = normalizePlatformPublishSettings(settings);
	for (const key of Object.keys(cleaned) as PublishablePlatformType[]) {
		delete cleaned[key].defaultAiPrompt;
	}
	const customXhsPrompt = cleaned.xiaohongshu.aiPrompt?.trim() ?? "";
	cleaned.xiaohongshu.aiPrompt = customXhsPrompt === DEFAULT_XIAOHONGSHU_PROMPT ? "" : customXhsPrompt;
	return cleaned;
}

export async function getPlatformPublishSettings(env: Env): Promise<PlatformPublishSettingsMap> {
	const raw = await getAppValue(env, PLATFORM_PUBLISH_SETTINGS_KV_KEY);
	if (!raw) return attachDefaultPrompts(normalizePlatformPublishSettings());

	try {
		return attachDefaultPrompts(normalizePlatformPublishSettings(JSON.parse(raw) as unknown));
	} catch {
		return attachDefaultPrompts(normalizePlatformPublishSettings());
	}
}

export async function setPlatformPublishSettings(
	env: Env,
	settings: unknown,
): Promise<PlatformPublishSettingsMap> {
	const stored = sanitizeForStorage(normalizePlatformPublishSettings(settings));
	await putAppValue(env, PLATFORM_PUBLISH_SETTINGS_KV_KEY, JSON.stringify(stored));
	return attachDefaultPrompts(stored);
}

export async function updatePlatformPublishSetting(
	env: Env,
	platform: PublishablePlatformType,
	patch: unknown,
): Promise<PlatformPublishSettingsMap> {
	const current = await getPlatformPublishSettings(env);
	const source = patch && typeof patch === "object" ? patch as Record<string, unknown> : {};
	const next = {
		...current,
		[platform]: {
			...createDefaultPlatformPublishSetting(platform),
			...current[platform],
			...source,
			platform,
		},
	};
	return await setPlatformPublishSettings(env, next);
}
