import type {
  ArticlePublication,
  PublishTask,
  PublishTaskStep,
  AccountStatistics,
  PublicationStatus,
  PublishTaskStatus,
  PublishStepStatus,
  PublishType,
  PublishTaskType,
  AccountConfig,
  PublishStepType
} from "@/worker/types/publications";
import type { PlatformType } from "@/worker/types";

export const PUBLISH_TASK_RETENTION_DAYS = 7;
export const PUBLISH_TASK_RETENTION_MS = PUBLISH_TASK_RETENTION_DAYS * 24 * 60 * 60 * 1000;

let publishIdColumnEnsured = false;

async function ensureArticlePublicationsPublishIdColumn(db: D1Database): Promise<void> {
	if (publishIdColumnEnsured) return;
	try {
		await db.prepare("ALTER TABLE article_publications ADD COLUMN publishId TEXT").run();
	} catch (error) {
		const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
		const alreadyExists = message.includes("duplicate column name")
			|| message.includes("already exists");
		if (!alreadyExists) {
			throw error;
		}
	}
	publishIdColumnEnsured = true;
}

// ==================== Article Publication Operations ====================

export async function createArticlePublication(
  db: D1Database,
  payload: {
    id: string;
    articleId: string;
    accountId: string;
    platform: PlatformType;
    publishType: PublishType;
    status?: PublicationStatus;
    startedAt?: number;
  }
): Promise<ArticlePublication> {
  await ensureArticlePublicationsPublishIdColumn(db);
  const now = Date.now();
  const publication: ArticlePublication = {
    ...payload,
    status: payload.status ?? "pending",
    startedAt: payload.startedAt ?? now,
    draftId: null,
    publishId: null,
    publishedUrl: null,
    errorMessage: null,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
  };

  await db.prepare(
    `INSERT INTO article_publications 
     (id, articleId, accountId, platform, status, publishType, draftId, publishId, publishedUrl, errorMessage, startedAt, completedAt, createdAt, updatedAt) 
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    publication.id,
    publication.articleId,
    publication.accountId,
    publication.platform,
    publication.status,
    publication.publishType,
    publication.draftId,
    publication.publishId,
    publication.publishedUrl,
    publication.errorMessage,
    publication.startedAt,
    publication.completedAt,
    publication.createdAt,
    publication.updatedAt
  ).run();

  return publication;
}

export async function updateArticlePublication(
  db: D1Database,
  id: string,
  updates: Partial<Pick<ArticlePublication, "status" | "draftId" | "publishId" | "publishedUrl" | "errorMessage" | "completedAt">>
): Promise<ArticlePublication | null> {
  await ensureArticlePublicationsPublishIdColumn(db);
  const current = await getArticlePublication(db, id);
  if (!current) return null;

  const now = Date.now();
  const next = {
    ...current,
    ...updates,
    updatedAt: now,
  };

  await db.prepare(
    `UPDATE article_publications 
     SET status = ?, draftId = ?, publishId = ?, publishedUrl = ?, errorMessage = ?, completedAt = ?, updatedAt = ? 
     WHERE id = ?`
  ).bind(
    next.status,
    next.draftId,
    next.publishId,
    next.publishedUrl,
    next.errorMessage,
    next.completedAt,
    next.updatedAt,
    id
  ).run();

  return next;
}

export async function getArticlePublication(db: D1Database, id: string): Promise<ArticlePublication | null> {
  const result = await db.prepare(
    "SELECT * FROM article_publications WHERE id = ?"
  ).bind(id).first<ArticlePublication>();

  return result ?? null;
}

export interface PublishTaskDbRow {
  id: string;
  type: PublishTaskType;
  status: PublishTaskStatus;
  articleIds: string;
  accountConfigs: string;
  scheduleTime: number | null;
  currentStep: number;
  idempotencyKey: string | null;
  totalSteps: number;
  progressData: string | null;
  resultData: string | null;
  errorData: string | null;
  createdAt: number;
  startedAt: number | null;
  completedAt: number | null;
  updatedAt: number;
}

export function parsePublishTaskRow(row: PublishTaskDbRow): PublishTask {
  return {
    ...row,
    articleIds: JSON.parse(row.articleIds),
    accountConfigs: JSON.parse(row.accountConfigs),
    progressData: row.progressData ? JSON.parse(row.progressData) : null,
    resultData: row.resultData ? JSON.parse(row.resultData) : null,
    errorData: row.errorData ? JSON.parse(row.errorData) : null,
  };
}

export interface AccountStatisticsDbRow {
  accountId: string;
  platform: PlatformType;
  totalPublished: number;
  totalDrafts: number;
  totalFailed: number;
  lastPublishedAt: number | null;
  lastPublishedArticleId: string | null;
  publishHistory?: string | null;
  updatedAt: number;
}

export function mapAccountStatisticsRow(
  row: AccountStatisticsDbRow,
  includeHistory = false,
): AccountStatistics {
  return {
    accountId: row.accountId,
    platform: row.platform,
    totalPublished: row.totalPublished,
    totalDrafts: row.totalDrafts,
    totalFailed: row.totalFailed,
    lastPublishedAt: row.lastPublishedAt,
    lastPublishedArticleId: row.lastPublishedArticleId,
    updatedAt: row.updatedAt,
    publishHistory: includeHistory && row.publishHistory ? JSON.parse(row.publishHistory) : [],
  };
}

export function buildListArticlePublicationsStatement(
  db: D1Database,
  filters?: { articleId?: string; accountId?: string; platform?: PlatformType; status?: PublicationStatus },
): D1PreparedStatement {
  let query = "SELECT * FROM article_publications WHERE 1=1";
  const params: unknown[] = [];

  if (filters?.articleId) {
    query += " AND articleId = ?";
    params.push(filters.articleId);
  }
  if (filters?.accountId) {
    query += " AND accountId = ?";
    params.push(filters.accountId);
  }
  if (filters?.platform) {
    query += " AND platform = ?";
    params.push(filters.platform);
  }
  if (filters?.status) {
    query += " AND status = ?";
    params.push(filters.status);
  }

  query += " ORDER BY updatedAt DESC, createdAt DESC";
  return db.prepare(query).bind(...params);
}

export async function listArticlePublications(
  db: D1Database,
  filters?: { articleId?: string; accountId?: string; platform?: PlatformType; status?: PublicationStatus }
): Promise<ArticlePublication[]> {
  const result = await buildListArticlePublicationsStatement(db, filters).all<ArticlePublication>();
  return result.results ?? [];
}

export async function getArticlePublicationsByArticleId(
  db: D1Database,
  articleId: string
): Promise<ArticlePublication[]> {
  return listArticlePublications(db, { articleId });
}

export async function deleteArticlePublication(db: D1Database, id: string): Promise<boolean> {
  const result = await db.prepare("DELETE FROM article_publications WHERE id = ?").bind(id).run();
  return result.success;
}

// ==================== Publish Task Operations ====================

export async function createPublishTask(
  db: D1Database,
  payload: {
    id: string;
    type: PublishTaskType;
    articleIds: string[];
    accountConfigs: AccountConfig[];
    idempotencyKey?: string | null;
    scheduleTime?: number | null;
  }
): Promise<PublishTask> {
  const now = Date.now();
  // Estimated workflow steps per article-account pair:
  // - draftOnly: 9 (skip publish verification)
  // - full publish: 10
  const stepsPerArticle = payload.accountConfigs.reduce((sum, config) => {
    return sum + (config.draftOnly ? 9 : 10);
  }, 0);
  const totalSteps = payload.articleIds.length * stepsPerArticle;

  const task: PublishTask = {
    ...payload,
    status: payload.scheduleTime && payload.scheduleTime > now ? "pending" : "pending",
    currentStep: 0,
    totalSteps,
    progressData: null,
    resultData: null,
    errorData: null,
    startedAt: null,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
  };

  await db.prepare(
    `INSERT INTO publish_tasks 
     (id, type, status, articleIds, accountConfigs, scheduleTime, currentStep, idempotencyKey, totalSteps, progressData, resultData, errorData, createdAt, startedAt, completedAt, updatedAt) 
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    task.id,
    task.type,
    task.status,
    JSON.stringify(task.articleIds),
    JSON.stringify(task.accountConfigs),
    task.scheduleTime ?? null,
    task.currentStep,
    task.idempotencyKey ?? null,
    task.totalSteps,
    task.progressData ? JSON.stringify(task.progressData) : null,
    task.resultData ? JSON.stringify(task.resultData) : null,
    task.errorData ? JSON.stringify(task.errorData) : null,
    task.createdAt,
    task.startedAt,
    task.completedAt,
    task.updatedAt
  ).run();

  return task;
}

export async function getPublishTask(db: D1Database, id: string): Promise<PublishTask | null> {
  const result = await db.prepare("SELECT * FROM publish_tasks WHERE id = ?").bind(id).first<{
    id: string;
    type: PublishTaskType;
    status: PublishTaskStatus;
    articleIds: string;
    accountConfigs: string;
    scheduleTime: number | null;
    currentStep: number;
    idempotencyKey: string | null;
    totalSteps: number;
    progressData: string | null;
    resultData: string | null;
    errorData: string | null;
    createdAt: number;
    startedAt: number | null;
    completedAt: number | null;
    updatedAt: number;
  }>();

  if (!result) return null;

  return {
    ...result,
    articleIds: JSON.parse(result.articleIds),
    accountConfigs: JSON.parse(result.accountConfigs),
    progressData: result.progressData ? JSON.parse(result.progressData) : null,
    resultData: result.resultData ? JSON.parse(result.resultData) : null,
    errorData: result.errorData ? JSON.parse(result.errorData) : null,
  };
}

export async function updatePublishTask(
  db: D1Database,
  id: string,
  updates: Partial<Pick<PublishTask, "status" | "currentStep" | "totalSteps" | "progressData" | "resultData" | "errorData" | "startedAt" | "completedAt">>
): Promise<PublishTask | null> {
  const current = await getPublishTask(db, id);
  if (!current) return null;

  const now = Date.now();
  const next = {
    ...current,
    ...updates,
    updatedAt: now,
  };

  await db.prepare(
    `UPDATE publish_tasks 
     SET status = ?, currentStep = ?, totalSteps = ?, progressData = ?, resultData = ?, errorData = ?, startedAt = ?, completedAt = ?, updatedAt = ? 
     WHERE id = ?`
  ).bind(
    next.status,
    next.currentStep,
    next.totalSteps,
    next.progressData ? JSON.stringify(next.progressData) : null,
    next.resultData ? JSON.stringify(next.resultData) : null,
    next.errorData ? JSON.stringify(next.errorData) : null,
    next.startedAt,
    next.completedAt,
    next.updatedAt,
    id
  ).run();

  return next;
}

export async function getPublishTaskByIdempotencyKey(
  db: D1Database,
  idempotencyKey: string,
): Promise<PublishTask | null> {
  const result = await db
    .prepare("SELECT * FROM publish_tasks WHERE idempotencyKey = ? ORDER BY createdAt DESC LIMIT 1")
    .bind(idempotencyKey)
    .first<{
      id: string;
      type: PublishTaskType;
      status: PublishTaskStatus;
      articleIds: string;
      accountConfigs: string;
      scheduleTime: number | null;
      currentStep: number;
      idempotencyKey: string | null;
      totalSteps: number;
      progressData: string | null;
      resultData: string | null;
      errorData: string | null;
      createdAt: number;
      startedAt: number | null;
      completedAt: number | null;
      updatedAt: number;
    }>();

  if (!result) return null;

  return {
    ...result,
    articleIds: JSON.parse(result.articleIds),
    accountConfigs: JSON.parse(result.accountConfigs),
    progressData: result.progressData ? JSON.parse(result.progressData) : null,
    resultData: result.resultData ? JSON.parse(result.resultData) : null,
    errorData: result.errorData ? JSON.parse(result.errorData) : null,
  };
}

export function buildListPublishTasksStatement(
  db: D1Database,
  filters?: { status?: PublishTaskStatus; limit?: number; offset?: number; minCreatedAt?: number },
): D1PreparedStatement {
  let query = "SELECT * FROM publish_tasks WHERE 1=1";
  const params: unknown[] = [];

  if (filters?.status) {
    query += " AND status = ?";
    params.push(filters.status);
  }
  if (typeof filters?.minCreatedAt === "number") {
    query += " AND (createdAt >= ? OR status = 'processing')";
    params.push(filters.minCreatedAt);
  }

  query += " ORDER BY createdAt DESC";

  if (filters?.limit) {
    query += " LIMIT ?";
    params.push(filters.limit);
    if (filters.offset && filters.offset > 0) {
      query += " OFFSET ?";
      params.push(filters.offset);
    }
  }

  return db.prepare(query).bind(...params);
}

export async function listPublishTasks(
  db: D1Database,
  filters?: { status?: PublishTaskStatus; limit?: number; offset?: number; minCreatedAt?: number }
): Promise<PublishTask[]> {
  const result = await buildListPublishTasksStatement(db, filters).all<PublishTaskDbRow>();
  return (result.results ?? []).map(parsePublishTaskRow);
}

export async function getPendingScheduledTasks(db: D1Database): Promise<PublishTask[]> {
  const now = Date.now();
  const result = await db.prepare(
    `SELECT * FROM publish_tasks 
     WHERE status = 'pending' AND scheduleTime IS NOT NULL AND scheduleTime <= ? 
     ORDER BY scheduleTime ASC`
  ).bind(now).all<{
    id: string;
    type: PublishTaskType;
    status: PublishTaskStatus;
    articleIds: string;
    accountConfigs: string;
    scheduleTime: number | null;
    currentStep: number;
    idempotencyKey: string | null;
    totalSteps: number;
    progressData: string | null;
    resultData: string | null;
    errorData: string | null;
    createdAt: number;
    startedAt: number | null;
    completedAt: number | null;
    updatedAt: number;
  }>();

  return (result.results ?? []).map(row => ({
    ...row,
    articleIds: JSON.parse(row.articleIds),
    accountConfigs: JSON.parse(row.accountConfigs),
    progressData: row.progressData ? JSON.parse(row.progressData) : null,
    resultData: row.resultData ? JSON.parse(row.resultData) : null,
    errorData: row.errorData ? JSON.parse(row.errorData) : null,
  }));
}

export async function deletePublishTask(db: D1Database, id: string): Promise<boolean> {
  await db.prepare("DELETE FROM publish_task_steps WHERE taskId = ?").bind(id).run();
  const result = await db.prepare("DELETE FROM publish_tasks WHERE id = ?").bind(id).run();
  return result.success;
}

function readChangedRows(result: D1Result<unknown>): number {
  const meta = result.meta as { changes?: number; rows_written?: number } | undefined;
  return meta?.changes ?? meta?.rows_written ?? 0;
}

export async function deletePublishTasks(db: D1Database, ids: string[]): Promise<number> {
  const normalizedIds = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
  if (normalizedIds.length === 0) return 0;

  let deleted = 0;
  for (let i = 0; i < normalizedIds.length; i += 50) {
    const chunk = normalizedIds.slice(i, i + 50);
    const placeholders = chunk.map(() => "?").join(", ");
    await db.prepare(`DELETE FROM publish_task_steps WHERE taskId IN (${placeholders})`).bind(...chunk).run();
    const result = await db.prepare(`DELETE FROM publish_tasks WHERE id IN (${placeholders})`).bind(...chunk).run();
    deleted += readChangedRows(result);
  }

  return deleted;
}

export async function clearPublishTasks(
  db: D1Database,
  filters?: { status?: PublishTaskStatus },
): Promise<number> {
  const params: unknown[] = [];
  let whereClause = "";
  if (filters?.status) {
    whereClause = " WHERE status = ?";
    params.push(filters.status);
  }

  await db.prepare(`DELETE FROM publish_task_steps WHERE taskId IN (SELECT id FROM publish_tasks${whereClause})`).bind(...params).run();
  const result = await db.prepare(`DELETE FROM publish_tasks${whereClause}`).bind(...params).run();
  return readChangedRows(result);
}

export async function deletePublishTasksOlderThan(db: D1Database, cutoff: number): Promise<number> {
  const [expiredTask, expiredStep, orphanStep] = await Promise.all([
    db
      .prepare("SELECT 1 AS found FROM publish_tasks WHERE createdAt < ? AND status != 'processing' LIMIT 1")
      .bind(cutoff)
      .first<{ found: number }>(),
    db
      .prepare("SELECT 1 AS found FROM publish_task_steps WHERE createdAt < ? LIMIT 1")
      .bind(cutoff)
      .first<{ found: number }>(),
    db
      .prepare("SELECT 1 AS found FROM publish_task_steps s LEFT JOIN publish_tasks t ON t.id = s.taskId WHERE t.id IS NULL LIMIT 1")
      .first<{ found: number }>(),
  ]);

  if (!expiredTask && !expiredStep && !orphanStep) {
    return 0;
  }

  const statements: D1PreparedStatement[] = [];
  let deleteTasksResultIndex = -1;

  if (expiredTask) {
    statements.push(
      db
        .prepare("DELETE FROM publish_task_steps WHERE taskId IN (SELECT id FROM publish_tasks WHERE createdAt < ? AND status != 'processing')")
        .bind(cutoff),
    );
    deleteTasksResultIndex = statements.length;
    statements.push(
      db
        .prepare("DELETE FROM publish_tasks WHERE createdAt < ? AND status != 'processing'")
        .bind(cutoff),
    );
  }

  if (expiredStep) {
    statements.push(
      db
        .prepare("DELETE FROM publish_task_steps WHERE createdAt < ? AND taskId NOT IN (SELECT id FROM publish_tasks WHERE status = 'processing')")
        .bind(cutoff),
    );
  }

  if (orphanStep || expiredTask) {
    statements.push(
      db.prepare("DELETE FROM publish_task_steps WHERE taskId NOT IN (SELECT id FROM publish_tasks)"),
    );
  }

  const results = await db.batch(statements);
  return deleteTasksResultIndex >= 0 ? readChangedRows(results[deleteTasksResultIndex]) : 0;
}

// ==================== Publish Task Step Operations ====================

export async function createPublishTaskStep(
  db: D1Database,
  payload: {
    id: string;
    taskId: string;
    stepNumber: number;
    articleId?: string | null;
    accountId?: string | null;
    platform: PlatformType;
    stepType: PublishStepType;
    inputData?: Record<string, unknown> | null;
  }
): Promise<PublishTaskStep> {
  const now = Date.now();
  const step: PublishTaskStep = {
    ...payload,
    status: "pending",
    startTime: null,
    endTime: null,
    duration: null,
    outputData: null,
    errorMessage: null,
    retryCount: 0,
    createdAt: now,
  };

  await db.prepare(
    `INSERT INTO publish_task_steps 
     (id, taskId, stepNumber, articleId, accountId, platform, stepType, status, startTime, endTime, duration, inputData, outputData, errorMessage, retryCount, createdAt) 
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    step.id,
    step.taskId,
    step.stepNumber,
    step.articleId ?? null,
    step.accountId ?? null,
    step.platform,
    step.stepType,
    step.status,
    step.startTime,
    step.endTime,
    step.duration,
    step.inputData ? JSON.stringify(step.inputData) : null,
    step.outputData ? JSON.stringify(step.outputData) : null,
    step.errorMessage,
    step.retryCount,
    step.createdAt
  ).run();

  return step;
}

export async function updatePublishTaskStep(
  db: D1Database,
  id: string,
  updates: Partial<Pick<PublishTaskStep, "status" | "startTime" | "endTime" | "duration" | "outputData" | "errorMessage" | "retryCount">>
): Promise<PublishTaskStep | null> {
  const current = await getPublishTaskStep(db, id);
  if (!current) return null;

  const next = {
    ...current,
    ...updates,
  };

  await db.prepare(
    `UPDATE publish_task_steps 
     SET status = ?, startTime = ?, endTime = ?, duration = ?, outputData = ?, errorMessage = ?, retryCount = ? 
     WHERE id = ?`
  ).bind(
    next.status,
    next.startTime,
    next.endTime,
    next.duration,
    next.outputData ? JSON.stringify(next.outputData) : null,
    next.errorMessage,
    next.retryCount,
    id
  ).run();

  return next;
}

export async function getPublishTaskStep(db: D1Database, id: string): Promise<PublishTaskStep | null> {
  const result = await db.prepare("SELECT * FROM publish_task_steps WHERE id = ?").bind(id).first<{
    id: string;
    taskId: string;
    stepNumber: number;
    articleId: string | null;
    accountId: string | null;
    platform: PlatformType;
    stepType: PublishStepType;
    status: PublishStepStatus;
    startTime: number | null;
    endTime: number | null;
    duration: number | null;
    inputData: string | null;
    outputData: string | null;
    errorMessage: string | null;
    retryCount: number;
    createdAt: number;
  }>();

  if (!result) return null;

  return {
    ...result,
    inputData: result.inputData ? JSON.parse(result.inputData) : null,
    outputData: result.outputData ? JSON.parse(result.outputData) : null,
  };
}

export async function listPublishTaskSteps(
  db: D1Database,
  taskId: string
): Promise<PublishTaskStep[]> {
  const result = await db.prepare(
    "SELECT * FROM publish_task_steps WHERE taskId = ? ORDER BY stepNumber ASC"
  ).bind(taskId).all<{
    id: string;
    taskId: string;
    stepNumber: number;
    articleId: string | null;
    accountId: string | null;
    platform: PlatformType;
    stepType: PublishStepType;
    status: PublishStepStatus;
    startTime: number | null;
    endTime: number | null;
    duration: number | null;
    inputData: string | null;
    outputData: string | null;
    errorMessage: string | null;
    retryCount: number;
    createdAt: number;
  }>();

  return (result.results ?? []).map(row => ({
    ...row,
    inputData: row.inputData ? JSON.parse(row.inputData) : null,
    outputData: row.outputData ? JSON.parse(row.outputData) : null,
  }));
}

// ==================== Account Statistics Operations ====================

export async function getAccountStatistics(db: D1Database, accountId: string): Promise<AccountStatistics | null> {
  const result = await db.prepare("SELECT * FROM account_statistics WHERE accountId = ?").bind(accountId).first<{
    accountId: string;
    platform: PlatformType;
    totalPublished: number;
    totalDrafts: number;
    totalFailed: number;
    lastPublishedAt: number | null;
    lastPublishedArticleId: string | null;
    publishHistory: string | null;
    updatedAt: number;
  }>();

  if (!result) return null;

  return {
    ...result,
    publishHistory: result.publishHistory ? JSON.parse(result.publishHistory) : [],
  };
}

export async function createOrUpdateAccountStatistics(
  db: D1Database,
  accountId: string,
  platform: PlatformType,
  updates: {
    incrementPublished?: boolean;
    incrementDrafts?: boolean;
    incrementFailed?: boolean;
    lastPublishedAt?: number;
    lastPublishedArticleId?: string;
    newHistoryItem?: {
      articleId: string;
      articleTitle: string;
      status: PublicationStatus;
      publishType: PublishType;
      publishedAt: number;
      publishedUrl?: string | null;
    };
  }
): Promise<AccountStatistics> {
  const now = Date.now();
  const existing = await getAccountStatistics(db, accountId);

  let publishHistory = existing?.publishHistory ?? [];

  if (updates.newHistoryItem) {
    publishHistory = [updates.newHistoryItem, ...publishHistory].slice(0, 50); // Keep last 50
  }

  const stats: AccountStatistics = {
    accountId,
    platform,
    totalPublished: (existing?.totalPublished ?? 0) + (updates.incrementPublished ? 1 : 0),
    totalDrafts: (existing?.totalDrafts ?? 0) + (updates.incrementDrafts ? 1 : 0),
    totalFailed: (existing?.totalFailed ?? 0) + (updates.incrementFailed ? 1 : 0),
    lastPublishedAt: updates.lastPublishedAt ?? existing?.lastPublishedAt ?? null,
    lastPublishedArticleId: updates.lastPublishedArticleId ?? existing?.lastPublishedArticleId ?? null,
    publishHistory,
    updatedAt: now,
  };

  await db.prepare(
    `INSERT INTO account_statistics 
     (accountId, platform, totalPublished, totalDrafts, totalFailed, lastPublishedAt, lastPublishedArticleId, publishHistory, updatedAt) 
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(accountId) DO UPDATE SET
     totalPublished = excluded.totalPublished,
     totalDrafts = excluded.totalDrafts,
     totalFailed = excluded.totalFailed,
     lastPublishedAt = excluded.lastPublishedAt,
     lastPublishedArticleId = excluded.lastPublishedArticleId,
     publishHistory = excluded.publishHistory,
     updatedAt = excluded.updatedAt`
  ).bind(
    stats.accountId,
    stats.platform,
    stats.totalPublished,
    stats.totalDrafts,
    stats.totalFailed,
    stats.lastPublishedAt,
    stats.lastPublishedArticleId,
    JSON.stringify(stats.publishHistory),
    stats.updatedAt
  ).run();

  return stats;
}

export function buildListAccountStatisticsStatement(
  db: D1Database,
  platform?: PlatformType,
  options?: { includeHistory?: boolean },
): D1PreparedStatement {
  const includeHistory = options?.includeHistory === true;
  const columns = includeHistory
    ? "accountId, platform, totalPublished, totalDrafts, totalFailed, lastPublishedAt, lastPublishedArticleId, publishHistory, updatedAt"
    : "accountId, platform, totalPublished, totalDrafts, totalFailed, lastPublishedAt, lastPublishedArticleId, updatedAt";
  let query = `SELECT ${columns} FROM account_statistics WHERE 1=1`;
  const params: unknown[] = [];

  if (platform) {
    query += " AND platform = ?";
    params.push(platform);
  }

  query += " ORDER BY updatedAt DESC";
  return db.prepare(query).bind(...params);
}

export async function listAccountStatistics(
  db: D1Database,
  platform?: PlatformType,
  options?: { includeHistory?: boolean }
): Promise<AccountStatistics[]> {
  const includeHistory = options?.includeHistory === true;
  const result = await buildListAccountStatisticsStatement(db, platform, options).all<AccountStatisticsDbRow>();
  return (result.results ?? []).map((row) => mapAccountStatisticsRow(row, includeHistory));
}
