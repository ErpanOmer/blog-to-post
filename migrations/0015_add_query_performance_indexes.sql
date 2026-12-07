-- Query performance indexes for sorting, filtering, and 7-day retention pruning
CREATE INDEX IF NOT EXISTS idx_articles_createdAt ON articles(createdAt DESC);
CREATE INDEX IF NOT EXISTS idx_articles_status_createdAt ON articles(status, createdAt DESC);
CREATE INDEX IF NOT EXISTS idx_platform_accounts_createdAt ON platform_accounts(createdAt DESC);
CREATE INDEX IF NOT EXISTS idx_platform_accounts_platform_createdAt ON platform_accounts(platform, createdAt DESC);
CREATE INDEX IF NOT EXISTS idx_article_publications_updatedAt_createdAt ON article_publications(updatedAt DESC, createdAt DESC);
CREATE INDEX IF NOT EXISTS idx_article_publications_article_updatedAt ON article_publications(articleId, updatedAt DESC, createdAt DESC);
CREATE INDEX IF NOT EXISTS idx_article_publications_account_updatedAt ON article_publications(accountId, updatedAt DESC, createdAt DESC);
CREATE INDEX IF NOT EXISTS idx_article_publications_platform_status ON article_publications(platform, status);
CREATE INDEX IF NOT EXISTS idx_publish_tasks_createdAt ON publish_tasks(createdAt DESC);
CREATE INDEX IF NOT EXISTS idx_publish_tasks_status_createdAt ON publish_tasks(status, createdAt DESC);
CREATE INDEX IF NOT EXISTS idx_publish_task_steps_taskId_stepNumber ON publish_task_steps(taskId, stepNumber ASC);
CREATE INDEX IF NOT EXISTS idx_publish_task_steps_createdAt ON publish_task_steps(createdAt);
CREATE INDEX IF NOT EXISTS idx_account_statistics_updatedAt ON account_statistics(updatedAt DESC);
