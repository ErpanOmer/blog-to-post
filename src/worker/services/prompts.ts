import { getAppValue } from "@/worker/db/app-storage";
import type { Env, PromptKey } from "@/worker/types";
import titlePrompt from "@/worker/prompts/title.prompt.txt?raw";
import generateContentSystemPrompt from "@/worker/prompts/generate-content-system-prompt.txt?raw";
import generateContentUserPrompt from "@/worker/prompts/generate-content-user-prompt.txt?raw";
import summaryPrompt from "@/worker/prompts/summary.prompt.txt?raw";
import tagsPrompt from "@/worker/prompts/tags.prompt.txt?raw";
import coverPrompt from "@/worker/prompts/cover.prompt.txt?raw";

const DEFAULT_PROMPTS: Record<PromptKey, string> = {
	title: titlePrompt,
	content: `${generateContentSystemPrompt}\n\n${generateContentUserPrompt}`,
	summary: summaryPrompt,
	tags: tagsPrompt,
	cover: coverPrompt,
};


export async function getPromptTemplate(env: Env, key: PromptKey) {
	const stored = await getAppValue(env, `prompt:${key}`);
	return stored ?? DEFAULT_PROMPTS[key];
}

