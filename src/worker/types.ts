export * from "@/shared/types";

// Backend-specific types
export interface AIGenerationOverrides {
	model?: string;
	temperature?: number;
	topP?: number;
	maxTokens?: number;
	requestTimeoutSec?: number;
	numCtx?: number;
	think?: string | boolean;
	format?: string;
	extraOptions?: Record<string, unknown>;
}

export interface AIProvider {
	generateTitleText(systemPrompt: string, userPrompt: string, model?: string): Promise<string>;
	generateMarkdownContent(systemPrompt: string, userPrompt: string, model?: string): Promise<string>;
	generateSummary(
		systemPrompt: string,
		userPrompt: string,
		overrides?: AIGenerationOverrides,
	): Promise<string>;
	generateTags(
		systemPrompt: string,
		userPrompt: string,
		overrides?: AIGenerationOverrides,
	): Promise<string>;
	generateImage(systemPrompt: string, userPrompt: string, model?: string): Promise<string>;
	generateWebsiteSlug?(systemPrompt: string, userPrompt: string): Promise<string>;
}

export interface Env {
	DB: D1Database;
	PROMPTS: KVNamespace;
	DRAFTS: R2Bucket;
	BACKUP_CONTROL?: Fetcher;
	ENCRYPTION_KEY?: string;
	ENVIRONMENT?: "production" | "development" | undefined;
	WEBSITE_BASE_URL?: string;
	WEBSITE_ADMIN_TOKEN?: string;
	WECHAT_RELAY_BASE_URL?: string;
	WECHAT_RELAY_API_KEY?: string;
	XHS_BROWSER_BASE_URL?: string;
	XHS_BROWSER_API_KEY?: string;
}
