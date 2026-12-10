-- D1 schema for blog-to-post

CREATE TABLE IF NOT EXISTS articles (
	id TEXT PRIMARY KEY,
	title TEXT NOT NULL,
	content TEXT NOT NULL,
	htmlContent TEXT,
	summary TEXT,
	tags TEXT,
	coverImage TEXT,
	platform TEXT NOT NULL,
	status TEXT NOT NULL, -- draft, reviewed, scheduled, published, failed
	publishedAt INTEGER,
	draftId TEXT,
	createdAt INTEGER NOT NULL,
	updatedAt INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_articles_createdAt ON articles(createdAt DESC);
CREATE INDEX IF NOT EXISTS idx_articles_status_createdAt ON articles(status, createdAt DESC);

CREATE TABLE IF NOT EXISTS tasks (
	id TEXT PRIMARY KEY,
	type TEXT NOT NULL, -- generate, publish
	status TEXT NOT NULL, -- pending, success, failed
	payload TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS platform_accounts (
	id TEXT PRIMARY KEY,
	platform TEXT NOT NULL, -- juejin, zhihu, wechat, wechat_v2, csdn, cnblogs, segmentfault, 51cto, website, xiaohongshu
	userId TEXT,
	userName TEXT,
	avatar TEXT,
	authToken TEXT, -- encrypted credential token
	description TEXT,
	isActive INTEGER DEFAULT 1,
	isVerified INTEGER DEFAULT 0,
	lastVerifiedAt INTEGER,
	createdAt INTEGER NOT NULL,
	updatedAt INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_platform_accounts_platform ON platform_accounts(platform);
CREATE INDEX IF NOT EXISTS idx_platform_accounts_createdAt ON platform_accounts(createdAt DESC);
CREATE INDEX IF NOT EXISTS idx_platform_accounts_platform_createdAt ON platform_accounts(platform, createdAt DESC);

CREATE TABLE IF NOT EXISTS article_publications (
	id TEXT PRIMARY KEY,
	articleId TEXT NOT NULL,
	accountId TEXT NOT NULL,
	platform TEXT NOT NULL,
	status TEXT NOT NULL, -- pending, draft_created, publishing, published, failed, cancelled
	publishType TEXT NOT NULL, -- draft_only, full_publish
	draftId TEXT,
	publishId TEXT,
	publishedUrl TEXT,
	errorMessage TEXT,
	startedAt INTEGER NOT NULL,
	completedAt INTEGER,
	createdAt INTEGER NOT NULL,
	updatedAt INTEGER NOT NULL,
	FOREIGN KEY (articleId) REFERENCES articles(id) ON DELETE CASCADE,
	FOREIGN KEY (accountId) REFERENCES platform_accounts(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_article_publications_articleId ON article_publications(articleId);
CREATE INDEX IF NOT EXISTS idx_article_publications_accountId ON article_publications(accountId);
CREATE INDEX IF NOT EXISTS idx_article_publications_platform ON article_publications(platform);
CREATE INDEX IF NOT EXISTS idx_article_publications_status ON article_publications(status);
CREATE INDEX IF NOT EXISTS idx_article_publications_updatedAt_createdAt ON article_publications(updatedAt DESC, createdAt DESC);
CREATE INDEX IF NOT EXISTS idx_article_publications_article_updatedAt ON article_publications(articleId, updatedAt DESC, createdAt DESC);
CREATE INDEX IF NOT EXISTS idx_article_publications_account_updatedAt ON article_publications(accountId, updatedAt DESC, createdAt DESC);
CREATE INDEX IF NOT EXISTS idx_article_publications_platform_status ON article_publications(platform, status);

CREATE TABLE IF NOT EXISTS publish_tasks (
	id TEXT PRIMARY KEY,
	type TEXT NOT NULL, -- single, batch, scheduled
	status TEXT NOT NULL, -- pending, processing, completed, failed, cancelled
	articleIds TEXT NOT NULL, -- JSON array
	accountConfigs TEXT NOT NULL, -- JSON object array
	scheduleTime INTEGER,
	currentStep INTEGER DEFAULT 0,
	idempotencyKey TEXT,
	totalSteps INTEGER NOT NULL,
	progressData TEXT,
	resultData TEXT,
	errorData TEXT,
	createdAt INTEGER NOT NULL,
	startedAt INTEGER,
	completedAt INTEGER,
	updatedAt INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_publish_tasks_status ON publish_tasks(status);
CREATE INDEX IF NOT EXISTS idx_publish_tasks_scheduleTime ON publish_tasks(scheduleTime);
CREATE UNIQUE INDEX IF NOT EXISTS idx_publish_tasks_idempotencyKey ON publish_tasks(idempotencyKey);
CREATE INDEX IF NOT EXISTS idx_publish_tasks_createdAt ON publish_tasks(createdAt DESC);
CREATE INDEX IF NOT EXISTS idx_publish_tasks_status_createdAt ON publish_tasks(status, createdAt DESC);

CREATE TABLE IF NOT EXISTS publish_task_steps (
	id TEXT PRIMARY KEY,
	taskId TEXT NOT NULL,
	stepNumber INTEGER NOT NULL,
	articleId TEXT,
	accountId TEXT,
	platform TEXT NOT NULL,
	stepType TEXT NOT NULL, -- validate_account, create_draft, publish_article, verify_result
	status TEXT NOT NULL, -- pending, running, completed, failed, skipped
	startTime INTEGER,
	endTime INTEGER,
	duration INTEGER,
	inputData TEXT,
	outputData TEXT,
	errorMessage TEXT,
	retryCount INTEGER DEFAULT 0,
	createdAt INTEGER NOT NULL,
	FOREIGN KEY (taskId) REFERENCES publish_tasks(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_publish_task_steps_taskId ON publish_task_steps(taskId);
CREATE INDEX IF NOT EXISTS idx_publish_task_steps_status ON publish_task_steps(status);
CREATE INDEX IF NOT EXISTS idx_publish_task_steps_taskId_stepNumber ON publish_task_steps(taskId, stepNumber ASC);
CREATE INDEX IF NOT EXISTS idx_publish_task_steps_createdAt ON publish_task_steps(createdAt);

CREATE TABLE IF NOT EXISTS account_statistics (
	accountId TEXT PRIMARY KEY,
	platform TEXT NOT NULL,
	totalPublished INTEGER DEFAULT 0,
	totalDrafts INTEGER DEFAULT 0,
	totalFailed INTEGER DEFAULT 0,
	lastPublishedAt INTEGER,
	lastPublishedArticleId TEXT,
	publishHistory TEXT,
	updatedAt INTEGER NOT NULL,
	FOREIGN KEY (accountId) REFERENCES platform_accounts(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_account_statistics_platform ON account_statistics(platform);
CREATE INDEX IF NOT EXISTS idx_account_statistics_updatedAt ON account_statistics(updatedAt DESC);

CREATE TABLE IF NOT EXISTS ai_provider_profiles (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL UNIQUE,
	protocol TEXT NOT NULL CHECK (protocol IN ('openai-compatible', 'anthropic')),
	baseUrl TEXT NOT NULL,
	apiKeyCiphertext TEXT,
	defaultModel TEXT NOT NULL,
	enabled INTEGER NOT NULL DEFAULT 1,
	lastVerifiedAt INTEGER,
	lastVerificationStatus TEXT CHECK (lastVerificationStatus IS NULL OR lastVerificationStatus IN ('success', 'failed')),
	lastVerificationMessage TEXT,
	createdAt INTEGER NOT NULL,
	updatedAt INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_provider_profiles_name ON ai_provider_profiles(name);
CREATE INDEX IF NOT EXISTS idx_ai_provider_profiles_enabled ON ai_provider_profiles(enabled);

CREATE TABLE IF NOT EXISTS ai_model_routes (
	feature TEXT PRIMARY KEY CHECK (feature IN ('default', 'title', 'content', 'summary', 'tags', 'cover', 'website_slug')),
	providerId TEXT NOT NULL,
	model TEXT NOT NULL,
	temperature REAL,
	topP REAL,
	maxTokens INTEGER,
	requestTimeoutSec INTEGER,
	updatedAt INTEGER NOT NULL,
	FOREIGN KEY (providerId) REFERENCES ai_provider_profiles(id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_ai_model_routes_providerId ON ai_model_routes(providerId);

CREATE TABLE IF NOT EXISTS app_storage_entries (
	kind TEXT NOT NULL CHECK (kind IN ('kv', 'r2')),
	key TEXT NOT NULL,
	expiration INTEGER,
	metadata TEXT,
	size INTEGER NOT NULL,
	revision TEXT NOT NULL,
	PRIMARY KEY (kind, key)
);

CREATE TABLE IF NOT EXISTS app_storage_chunks (
	kind TEXT NOT NULL,
	key TEXT NOT NULL,
	revision TEXT NOT NULL,
	chunk_index INTEGER NOT NULL,
	data TEXT NOT NULL,
	PRIMARY KEY (kind, key, revision, chunk_index),
	FOREIGN KEY (kind, key) REFERENCES app_storage_entries(kind, key) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS app_storage_migrations (
	name TEXT PRIMARY KEY,
	completed_at INTEGER NOT NULL,
	details TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_runtime_override (
	id INTEGER PRIMARY KEY CHECK (id = 1),
	value TEXT NOT NULL
);
