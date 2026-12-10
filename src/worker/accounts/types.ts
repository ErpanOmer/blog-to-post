import type { PlatformType } from "@/worker/types";
import type { Env } from "@/worker/types";
import type { Article as SharedArticle } from "@/shared/types";
import type { ImageOperationStats, PublishImageRuntime } from "@/worker/utils/media";

export interface AccountInfo {
    id: string;
    name: string;
    avatar?: string;
    isLogin: boolean;
    isRealname?: boolean;
}

export interface AccountStatus {
    isActive: boolean;
    isVerified: boolean;
    lastVerifiedAt: number;
    message: string;
}

export interface ArticleDraft {
    id: string;
    title: string;
    content: string;
    htmlContent?: string;
    createdAt: number;
    url: string;
}

export interface Article {
    id: string;
    title: string;
    content: string;
    publishedAt?: number;
    status: "draft" | "published" | "deleted";
}

export interface VerifyResult {
    valid: boolean;
    message: string;
    accountInfo?: AccountInfo;
}

export interface ArticlePublishResult {
    success: boolean;
    articleId?: string;
    message: string;
    url?: string;
}

export interface ImageUploadResult {
    success: boolean;
    url?: string;
    message: string;
}

export type PublishTraceLevel = "info" | "warn" | "error";

export interface PublishTraceEvent {
    stage: string;
    message: string;
    level?: PublishTraceLevel;
    metadata?: Record<string, unknown>;
}

export type PublishTraceLogger = (event: PublishTraceEvent) => void | Promise<void>;

export interface AccountService {
    platform: PlatformType;

    verify(): Promise<VerifyResult>;

    status(): Promise<AccountStatus>;

    info(): Promise<AccountInfo>;

    articleDraft(article: SharedArticle): Promise<ArticleDraft | null>;

    articlePublish(article: SharedArticle): Promise<ArticlePublishResult>;

    articleDelete(articleId: string): Promise<{ success: boolean; message: string }>;

    articleList(page?: number, pageSize?: number): Promise<Article[]>;

    articleDetail(articleId: string): Promise<Article | null>;

    articleTags(articleId: string): Promise<string[]>;

    imageUpload(imageData: string, filename?: string): Promise<ImageUploadResult>;

    setPublishImageRuntime?(runtime?: PublishImageRuntime): void;
    clearPublishImageRuntime?(): void;
    getLastImageOperationStats?(): ImageOperationStats;

    // Optional publish trace hooks for observability
    setPublishTraceLogger?(logger?: PublishTraceLogger): void;
    clearPublishTraceLogger?(): void;

    // Optional hint for single-shot platforms (e.g. Xiaohongshu) to distinguish
    // private draft creation from full publish without creating duplicate posts.
    setDraftOnlyMode?(draftOnly: boolean): void;
}

export type AccountServiceConstructor = new (authToken: string, env?: Env) => AccountService;
