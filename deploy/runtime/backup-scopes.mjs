import { statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

export const CACHE_KV_PREDICATE = "(key LIKE 'article-publication-link-check:%' OR key LIKE 'juejin:%' OR key = 'daily:candidate_titles')";
export const CLOUD_QUOTA_BYTES = 500_000_000;

export const BACKUP_SCOPE_DEFINITIONS = [
  {
    key: 'articles',
    label: '文章与草稿',
    description: '文章正文、摘要标签与草稿/发布 Markdown 附件',
    dependsOn: [],
    recreatable: false,
    backupSupported: true,
  },
  {
    key: 'accounts',
    label: '平台账号与统计',
    description: '各发布平台账号凭据（加密）与账号发布统计',
    dependsOn: [],
    recreatable: false,
    backupSupported: true,
  },
  {
    key: 'publications',
    label: '发布记录与外链',
    description: '文章在各平台的发布状态与外链记录（依赖文章与账号）',
    dependsOn: ['articles', 'accounts'],
    recreatable: false,
    backupSupported: true,
  },
  {
    key: 'ai_and_settings',
    label: 'AI 与系统设置',
    description: 'AI 服务商配置、模型路由及发布/站点设置',
    dependsOn: [],
    recreatable: false,
    backupSupported: true,
  },
  {
    key: 'task_logs',
    label: '发布任务与步骤日志',
    description: '最近 7 天本地任务与步骤日志（系统自动清理，不纳入云端备份）',
    dependsOn: [],
    recreatable: false,
    backupSupported: false,
  },
  {
    key: 'caches',
    label: '缓存与链接巡检',
    description: '发布外链巡检状态与掘金热榜等可重建缓存',
    dependsOn: [],
    recreatable: true,
    backupSupported: true,
  },
];

export const DEFAULT_BACKUP_SCOPES = {
  articles: true,
  accounts: true,
  publications: true,
  ai_and_settings: true,
  task_logs: false,
  caches: true,
};

const ARTICLE_STATUS_LABELS = {
  published: '已发布',
  draft: '草稿',
  reviewed: '已审校',
  scheduled: '定时发布',
  failed: '失败',
};

export function normalizeScopes(input) {
  const source = input && typeof input === 'object' ? input : {};
  const result = {
    articles: typeof source.articles === 'boolean' ? source.articles : true,
    accounts: typeof source.accounts === 'boolean' ? source.accounts : true,
    publications: typeof source.publications === 'boolean' ? source.publications : true,
    ai_and_settings: typeof source.ai_and_settings === 'boolean' ? source.ai_and_settings : true,
    task_logs: false,
    caches: typeof source.caches === 'boolean' ? source.caches : true,
  };
  if (!result.articles || !result.accounts) {
    result.publications = false;
  }
  return result;
}

export function hasAnyEnabledScope(scopes) {
  return Object.values(normalizeScopes(scopes)).some(Boolean);
}

export function isTableIncludedInScopes(tableName, rawScopes) {
  const scopes = normalizeScopes(rawScopes);
  switch (tableName) {
    case 'articles':
      return scopes.articles;
    case 'platform_accounts':
    case 'account_statistics':
      return scopes.accounts;
    case 'article_publications':
      return scopes.publications;
    case 'publish_tasks':
    case 'publish_task_steps':
    case 'tasks':
      return scopes.task_logs;
    case 'ai_provider_profiles':
    case 'ai_model_routes':
      return scopes.ai_and_settings;
    default:
      return true;
  }
}

export function appStorageWhereClause(rawScopes) {
  const scopes = normalizeScopes(rawScopes);
  const clauses = [];
  if (scopes.articles) clauses.push("kind = 'r2'");
  if (scopes.caches) clauses.push(`(kind = 'kv' AND ${CACHE_KV_PREDICATE})`);
  if (scopes.ai_and_settings) clauses.push(`(kind = 'kv' AND NOT ${CACHE_KV_PREDICATE})`);
  return clauses.length ? clauses.join(' OR ') : '1 = 0';
}

function tableExists(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function deleteTableIfExists(db, tableName, whereClause = '') {
  if (!tableExists(db, tableName)) return;
  const quoted = `"${tableName.replaceAll('"', '""')}"`;
  db.exec(whereClause ? `DELETE FROM ${quoted} WHERE ${whereClause}` : `DELETE FROM ${quoted}`);
}

export function pruneSnapshotForScopes(snapshotPath, rawScopes) {
  const scopes = normalizeScopes(rawScopes);
  if (Object.values(scopes).every(Boolean)) return;
  const db = new DatabaseSync(snapshotPath);
  try {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 10000; BEGIN IMMEDIATE');
    try {
      if (!scopes.publications) {
        deleteTableIfExists(db, 'article_publications');
      }
      if (!scopes.articles) {
        deleteTableIfExists(db, 'articles');
        deleteTableIfExists(db, 'app_storage_entries', "kind = 'r2'");
      }
      if (!scopes.accounts) {
        deleteTableIfExists(db, 'account_statistics');
        deleteTableIfExists(db, 'platform_accounts');
      }
      if (!scopes.task_logs) {
        deleteTableIfExists(db, 'publish_task_steps');
        deleteTableIfExists(db, 'publish_tasks');
        deleteTableIfExists(db, 'tasks');
      }
      if (!scopes.ai_and_settings) {
        deleteTableIfExists(db, 'ai_model_routes');
        deleteTableIfExists(db, 'ai_provider_profiles');
        deleteTableIfExists(db, 'app_storage_entries', `kind = 'kv' AND NOT ${CACHE_KV_PREDICATE}`);
      }
      if (!scopes.caches) {
        deleteTableIfExists(db, 'app_storage_entries', `kind = 'kv' AND ${CACHE_KV_PREDICATE}`);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    db.exec('VACUUM');
  } finally {
    db.close();
  }
}

function tableStats(db, tableName) {
  if (!tableExists(db, tableName)) return { count: 0, bytes: 0 };
  const quoted = `"${tableName.replaceAll('"', '""')}"`;
  const cols = db.prepare(`PRAGMA table_info(${quoted})`).all().map((col) => col.name);
  if (!cols.length) return { count: 0, bytes: 0 };
  const sumExpr = cols.map((col) => `coalesce(length(CAST("${col.replaceAll('"', '""')}" AS BLOB)), 0)`).join(' + ');
  const row = db.prepare(`SELECT count(*) AS count, coalesce(sum(${sumExpr}), 0) AS bytes FROM ${quoted}`).get();
  return { count: Number(row?.count ?? 0), bytes: Number(row?.bytes ?? 0) };
}

function storageStats(db, whereClause) {
  if (!tableExists(db, 'app_storage_entries')) return { count: 0, bytes: 0 };
  const entries = db.prepare(
    `SELECT count(*) AS count, coalesce(sum(size), 0) AS rawBytes FROM app_storage_entries WHERE ${whereClause}`,
  ).get();
  let chunkBytes = 0;
  if (tableExists(db, 'app_storage_chunks')) {
    const chunks = db.prepare(
      `SELECT coalesce(sum(length(data)), 0) AS bytes FROM app_storage_chunks WHERE ${whereClause}`,
    ).get();
    chunkBytes = Number(chunks?.bytes ?? 0);
  }
  return {
    count: Number(entries?.count ?? 0),
    bytes: Math.max(Number(entries?.rawBytes ?? 0), chunkBytes),
  };
}

function collectStats(db) {
  const articles = tableStats(db, 'articles');
  const draftsBlobs = storageStats(db, "kind = 'r2'");
  const accounts = tableStats(db, 'platform_accounts');
  const accountStats = tableStats(db, 'account_statistics');
  const publications = tableStats(db, 'article_publications');
  const aiProfiles = tableStats(db, 'ai_provider_profiles');
  const aiRoutes = tableStats(db, 'ai_model_routes');
  const kvSettings = storageStats(db, `kind = 'kv' AND NOT ${CACHE_KV_PREDICATE}`);
  const publishTasks = tableStats(db, 'publish_tasks');
  const publishTaskSteps = tableStats(db, 'publish_task_steps');
  const genericTasks = tableStats(db, 'tasks');
  const caches = storageStats(db, `kind = 'kv' AND ${CACHE_KV_PREDICATE}`);

  const categoryBytes = {
    articles: articles.bytes + draftsBlobs.bytes,
    accounts: accounts.bytes + accountStats.bytes,
    publications: publications.bytes,
    ai_and_settings: aiProfiles.bytes + aiRoutes.bytes + kvSettings.bytes,
    task_logs: publishTasks.bytes + publishTaskSteps.bytes + genericTasks.bytes,
    caches: caches.bytes,
  };

  return {
    articles,
    draftsBlobs,
    accounts,
    accountStats,
    publications,
    aiProfiles,
    aiRoutes,
    kvSettings,
    publishTasks,
    publishTaskSteps,
    genericTasks,
    caches,
    categoryBytes,
  };
}

export function inspectDatabaseSummary(db, rawScopes, sqliteBytes = 0) {
  const scopes = normalizeScopes(rawScopes);
  const stats = collectStats(db);
  return {
    sqliteBytes: Number(sqliteBytes) || 0,
    scopes,
    counts: {
      articles: stats.articles.count,
      accounts: stats.accounts.count,
      publications: stats.publications.count,
      aiProfiles: stats.aiProfiles.count,
      publishTasks: stats.publishTasks.count,
      publishTaskSteps: stats.publishTaskSteps.count,
      draftsBlobs: stats.draftsBlobs.count,
      cacheEntries: stats.caches.count,
    },
    categoryBytes: stats.categoryBytes,
  };
}

export function inspectDatabaseOverview(dbPath, { scopes: rawScopes, paused = false, cloudBytes = null, lastBackupSummary = null } = {}) {
  const scopes = normalizeScopes(rawScopes);
  let dbFileBytes = 0;
  try { dbFileBytes = statSync(dbPath).size; } catch {}

  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    const stats = collectStats(db);

    const articleStatusRows = tableExists(db, 'articles')
      ? db.prepare('SELECT status, count(*) AS count FROM articles GROUP BY status ORDER BY count DESC').all()
      : [];
    const articleStatusBreakdown = articleStatusRows.map((row) => ({
      status: String(row.status),
      label: ARTICLE_STATUS_LABELS[row.status] ?? String(row.status),
      count: Number(row.count ?? 0),
    }));
    const articlesPublished = articleStatusBreakdown.find((item) => item.status === 'published')?.count ?? 0;
    const articlesDraft = articleStatusBreakdown.find((item) => item.status === 'draft')?.count ?? 0;

    const accountsActive = tableExists(db, 'platform_accounts')
      ? Number(db.prepare('SELECT count(*) AS count FROM platform_accounts WHERE isActive = 1').get()?.count ?? 0)
      : 0;
    const platformAccountsBreakdown = tableExists(db, 'platform_accounts')
      ? db.prepare('SELECT platform, count(*) AS total, sum(CASE WHEN isActive = 1 THEN 1 ELSE 0 END) AS active FROM platform_accounts GROUP BY platform ORDER BY total DESC').all()
        .map((row) => ({
          platform: String(row.platform),
          total: Number(row.total ?? 0),
          active: Number(row.active ?? 0),
        }))
      : [];

    const publicationsSuccess = tableExists(db, 'article_publications')
      ? Number(db.prepare("SELECT count(*) AS count FROM article_publications WHERE status IN ('published', 'draft_created')").get()?.count ?? 0)
      : 0;

    const categoryDetails = {
      articles: {
        records: stats.articles.count + stats.draftsBlobs.count,
        bytes: stats.categoryBytes.articles,
        details: [
          { label: '文章条目', count: stats.articles.count, bytes: stats.articles.bytes },
          { label: '草稿/正文附件', count: stats.draftsBlobs.count, bytes: stats.draftsBlobs.bytes },
        ],
      },
      accounts: {
        records: stats.accounts.count + stats.accountStats.count,
        bytes: stats.categoryBytes.accounts,
        details: [
          { label: '平台账号', count: stats.accounts.count, bytes: stats.accounts.bytes },
          { label: '账号统计', count: stats.accountStats.count, bytes: stats.accountStats.bytes },
        ],
      },
      publications: {
        records: stats.publications.count,
        bytes: stats.categoryBytes.publications,
        details: [
          { label: '发布记录', count: stats.publications.count, bytes: stats.publications.bytes },
        ],
      },
      ai_and_settings: {
        records: stats.aiProfiles.count + stats.aiRoutes.count + stats.kvSettings.count,
        bytes: stats.categoryBytes.ai_and_settings,
        details: [
          { label: 'AI 服务商', count: stats.aiProfiles.count, bytes: stats.aiProfiles.bytes },
          { label: '模型路由', count: stats.aiRoutes.count, bytes: stats.aiRoutes.bytes },
          { label: '系统与发布设置', count: stats.kvSettings.count, bytes: stats.kvSettings.bytes },
        ],
      },
      task_logs: {
        records: stats.publishTasks.count + stats.publishTaskSteps.count + stats.genericTasks.count,
        bytes: stats.categoryBytes.task_logs,
        details: [
          { label: '发布任务', count: stats.publishTasks.count, bytes: stats.publishTasks.bytes },
          { label: '任务步骤日志', count: stats.publishTaskSteps.count, bytes: stats.publishTaskSteps.bytes },
          { label: '历史通用任务', count: stats.genericTasks.count, bytes: stats.genericTasks.bytes },
        ],
      },
      caches: {
        records: stats.caches.count,
        bytes: stats.categoryBytes.caches,
        details: [
          { label: '链接巡检与热榜缓存', count: stats.caches.count, bytes: stats.caches.bytes },
        ],
      },
    };

    const categories = BACKUP_SCOPE_DEFINITIONS.map((def) => ({
      ...def,
      enabled: def.backupSupported ? Boolean(scopes[def.key]) : false,
      ...categoryDetails[def.key],
    }));

    const selectedBytes = categories.filter((c) => c.enabled).reduce((sum, c) => sum + c.bytes, 0);
    const excludedBytes = categories.filter((c) => !c.enabled).reduce((sum, c) => sum + c.bytes, 0);
    const totalRecords = categories.reduce((sum, c) => sum + c.records, 0);
    const selectedRecords = categories.filter((c) => c.enabled).reduce((sum, c) => sum + c.records, 0);

    return {
      dbFileBytes,
      selectedBytes,
      excludedBytes,
      totalRecords,
      selectedRecords,
      cloudBytes,
      cloudQuotaBytes: CLOUD_QUOTA_BYTES,
      scopes,
      paused: Boolean(paused),
      categories,
      highlights: {
        articlesTotal: stats.articles.count,
        articlesPublished,
        articlesDraft,
        accountsTotal: stats.accounts.count,
        accountsActive,
        publicationsTotal: stats.publications.count,
        publicationsSuccess,
        publishTasksTotal: stats.publishTasks.count,
        publishTaskStepsTotal: stats.publishTaskSteps.count,
        aiProfilesTotal: stats.aiProfiles.count,
        aiRoutesTotal: stats.aiRoutes.count,
        draftsBlobsTotal: stats.draftsBlobs.count,
        cacheEntriesTotal: stats.caches.count,
      },
      articleStatusBreakdown,
      platformAccountsBreakdown,
      lastBackupSummary,
    };
  } finally {
    db.close();
  }
}
