import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { constants, globSync } from 'node:fs';
import { copyFile, mkdir, readdir, rename, stat, unlink } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { Miniflare } from 'miniflare';
import { dataDir, runtimeOptions, workerConfig } from './config.mjs';
import { applyMigrationsToFile, migrate } from './migrate.mjs';
import { unlinkSqlite } from './backup-archive.mjs';
import { BackupManager } from './backup-manager.mjs';
import { createBackupControl } from './backup-control.mjs';
import { prepareRecoveredDatabase } from './backup-recovery.mjs';
import { beginDatabaseSwap, finishDatabaseSwap, recoverInterruptedSwap } from './backup-swap.mjs';
import { applyRuntimeOverride, ENV_KEYS, sealRuntimeOverride } from './backup-runtime-env.mjs';
import { unifyLegacyStorage } from './unify-storage.mjs';

if (!/^[a-f0-9]{64}$/i.test(process.env.ENCRYPTION_KEY || '')) {
  throw new Error('Supply the original ENCRYPTION_KEY (64 hex characters) in the runtime env file');
}
const baseKey = process.env.ENCRYPTION_KEY;
const baseEnvironment = Object.fromEntries(ENV_KEYS.filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
const crons = workerConfig.triggers?.crons || [];
if (crons.some(cron => cron !== '*/30 * * * *')) {
  throw new Error('Unsupported cron expression; explicitly implement it before enabling it on this server');
}
await recoverInterruptedSwap(dataDir);
async function cleanupOrphanedSqliteDir(directory) {
  let entries;
  try { entries = await readdir(directory); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  const existing = new Set(entries);
  for (const entry of entries) {
    if (!entry.endsWith('.sqlite-wal') && !entry.endsWith('.sqlite-shm')) continue;
    if (!existing.has(entry.slice(0, -4))) await unlink(path.join(directory, entry)).catch(() => {});
  }
}
await cleanupOrphanedSqliteDir(path.join(dataDir, 'migration-staging'));

function isUnifiedDatabase(file) {
  const conn = new DatabaseSync(file, { readOnly: true });
  try {
    return Boolean(conn.prepare("SELECT 1 AS ready FROM app_storage_migrations WHERE name = 'legacy-kv-r2-to-d1-v1'").get());
  } finally { conn.close(); }
}
const existingDbFiles = [...globSync(path.join(dataDir, 'd1/**/*.sqlite').replaceAll('\\', '/'))]
  .filter(file => path.basename(file) !== 'metadata.sqlite');
if (existingDbFiles.length === 1) applyRuntimeOverride(existingDbFiles[0], baseEnvironment, baseKey);
await migrate();
const dbFiles = [...globSync(path.join(dataDir, 'd1/**/*.sqlite').replaceAll('\\', '/'))]
  .filter(file => path.basename(file) !== 'metadata.sqlite');
if (dbFiles.length !== 1) throw new Error('Expected exactly one D1 database');
function pruneExpiredPublishTasksOffline(file) {
  const conn = new DatabaseSync(file);
  try {
    conn.exec('PRAGMA busy_timeout = 10000;');
    const hasTasks = conn.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'publish_tasks'").get();
    const hasSteps = conn.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'publish_task_steps'").get();
    if (!hasTasks || !hasSteps) return;
    const taskCutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    conn.exec('BEGIN IMMEDIATE');
    try {
      conn.prepare("DELETE FROM publish_task_steps WHERE taskId IN (SELECT id FROM publish_tasks WHERE createdAt < ? AND status != 'processing')").run(taskCutoff);
      conn.prepare("DELETE FROM publish_tasks WHERE createdAt < ? AND status != 'processing'").run(taskCutoff);
      conn.prepare("DELETE FROM publish_task_steps WHERE createdAt < ? AND taskId NOT IN (SELECT id FROM publish_tasks WHERE status = 'processing')").run(taskCutoff);
      conn.prepare("DELETE FROM publish_task_steps WHERE taskId NOT IN (SELECT id FROM publish_tasks)").run();
      conn.exec('COMMIT');
    } catch (error) {
      conn.exec('ROLLBACK');
      throw error;
    }
    conn.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
  } finally {
    conn.close();
  }
}

const dbPath = dbFiles[0];
try {
  pruneExpiredPublishTasksOffline(dbPath);
} catch (error) {
  console.error('Startup publish task retention cleanup skipped:', error?.message || error);
}
let mf;
let db;
let worker;
let stopping = false;
let maintenance = false;
let activeRequests = 0;
let scheduledRun = null;
let lastScheduledMinute = '';

const backupManager = new BackupManager({
  dataDir,
  dbPath,
  encryptionKey: baseKey,
  defaultDatabaseId: workerConfig.d1_databases.find(binding => binding.binding === 'DB')?.database_id ?? null,
  callbacks: {
    isMaintenance: () => maintenance || stopping,
    withUnifiedStorage: async (upload) => {
      if (!isUnifiedDatabase(dbPath)) {
        await withMaintenance(async () => {
          const staged = await unifyLegacyStorage(dbPath, { stageOnly: true });
          if (staged.alreadyMigrated) return;
          if (!staged.dbPath) throw new Error('无法准备统一存储迁移');
          try {
            await installDatabase(staged.dbPath);
          } finally { await unlinkSqlite(staged.dbPath); }
        });
      }
      return await upload(dbPath);
    },
    restore: async (staged) => await withMaintenance(async () => {
      const restoredEnv = staged.runtime?.env;
      const override = sealRuntimeOverride(restoredEnv, baseKey);
      prepareRecoveredDatabase(staged.destination, override);
      applyMigrationsToFile(staged.destination);
      await installDatabase(staged.destination);
    }),
  },
});

async function startRuntime() {
  applyRuntimeOverride(dbPath, baseEnvironment, baseKey);
  mf = new Miniflare(runtimeOptions(createBackupControl(backupManager)));
  await mf.ready;
  db = await mf.getD1Database('DB');
  worker = await mf.getWorker();
}

async function withMaintenance(action) {
  if (maintenance || stopping) throw new Error('服务器正在维护');
  maintenance = true;
  try {
    const deadline = Date.now() + 12 * 60 * 1000;
    while (activeRequests > 0 || scheduledRun || (await db.prepare("SELECT count(*) AS n FROM publish_tasks WHERE status = 'processing'").first()).n > 0) {
      if (Date.now() >= deadline) throw new Error('等待正在进行的请求或发布任务超时，请稍后重试');
      await delay(1000);
    }
    return await action();
  } finally { maintenance = false; }
}

async function moveIfPresent(source, destination, moved) {
  try {
    await stat(source);
    await rename(source, destination);
    moved.push({ source, destination });
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function installDatabase(stagedPath) {
  const rollbackDir = path.join(dataDir, 'backup', 'rollback', `${Date.now()}-${randomUUID()}`);
  await mkdir(rollbackDir, { recursive: true, mode: 0o700 });
  const replacement = `${dbPath}.${randomUUID()}.new`;
  const moved = [];
  let disposed = false;
  backupManager.closeWatcher();
  try {
    await mf.dispose();
    disposed = true;
    const original = new DatabaseSync(dbPath);
    try {
      const checkpoint = original.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
      if (checkpoint.busy) throw new Error('原数据库仍在使用，无法安全切换');
    } finally { original.close(); }
    await copyFile(stagedPath, replacement, constants.COPYFILE_EXCL);
    await beginDatabaseSwap(dataDir, dbPath, replacement, rollbackDir);
    for (const suffix of ['', '-wal', '-shm']) {
      await moveIfPresent(`${dbPath}${suffix}`, path.join(rollbackDir, `original.sqlite${suffix}`), moved);
    }
    if (!moved.some((item) => item.source === dbPath)) throw new Error('原数据库不存在');
    await rename(replacement, dbPath);
    await startRuntime();
    await finishDatabaseSwap(dataDir);
  } catch (error) {
    if (disposed) {
      await mf.dispose().catch(() => {});
      await recoverInterruptedSwap(dataDir);
      await unlink(replacement).catch(() => {});
      await startRuntime();
    }
    throw error;
  } finally { backupManager.start(); }
}

try { await backupManager.load(); }
catch (error) { backupManager.state.lastError = error instanceof Error ? error.message : '备份配置加载失败'; }
await startRuntime();
backupManager.start();

const server = createServer(async (req, res) => {
  let counted = false;
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (stopping) { res.writeHead(503, { 'Connection': 'close' }).end(); return; }
    if (maintenance) {
      if (req.method === 'GET' && url.pathname === '/__health') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ status: 'maintenance', revision: process.env.DEPLOY_REVISION || 'local' }));
      } else if (req.method === 'GET' && url.pathname === '/api/backup/status') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(backupManager.status()));
      } else res.writeHead(503, { 'Content-Type': 'application/json' }).end(JSON.stringify({ message: '服务器正在恢复或迁移数据' }));
      return;
    }
    if (url.pathname === '/__health') {
      if (stopping) { res.writeHead(503).end(); return; }
      await db.prepare('SELECT count(*) FROM articles').first();
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ status: 'ok', revision: process.env.DEPLOY_REVISION || 'local' }));
      return;
    }
    // Keep Miniflare control/debug endpoints on its private loopback listener.
    if (url.pathname.startsWith('/__')) { res.writeHead(404).end(); return; }
    activeRequests++;
    counted = true;
    const controller = new AbortController();
    res.on('close', () => { if (!res.writableFinished) controller.abort(); });
    const init = { method: req.method, headers: req.headers, signal: controller.signal };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      init.body = Readable.toWeb(req);
      init.duplex = 'half';
    }
    const response = await mf.dispatchFetch(url, init);
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) await pipeline(Readable.fromWeb(response.body), res);
    else res.end();
  } catch (error) {
    if (req.destroyed || res.destroyed) return;
    console.error('HTTP request failed:', error.name);
    if (!res.headersSent) res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, message: 'Service unavailable' }));
  } finally { if (counted) activeRequests--; }
});
server.requestTimeout = 300_000;
server.listen(Number(process.env.PORT || 18473), process.env.HOST || '127.0.0.1', () => console.log('Blog-to-Post ready'));

const scheduler = setInterval(() => {
  const now = new Date();
  const minute = now.toISOString().slice(0, 16);
  if (stopping || maintenance || scheduledRun || !crons.length || process.env.DISABLE_SCHEDULED === 'true' || now.getUTCMinutes() % 30 !== 0 || minute === lastScheduledMinute) return;
  lastScheduledMinute = minute;
  scheduledRun = worker.scheduled({ cron: '*/30 * * * *', scheduledTime: now.getTime() })
    .catch(error => console.error('Scheduled handler failed:', error.name))
    .finally(() => { scheduledRun = null; });
}, 1000);

async function shutdown() {
  if (stopping) return;
  stopping = true;
  clearInterval(scheduler);
  backupManager.closeWatcher();
  const deadline = setTimeout(() => process.exit(1), 290_000);
  deadline.unref();
  await new Promise(resolve => server.close(resolve));
  if (scheduledRun) await scheduledRun;
  if (backupManager.job) await backupManager.job.catch(() => {});
  backupManager.closeWatcher();
  // Publish work continues via waitUntil after the HTTP response has completed.
  // Allow those jobs to finish before closing the Worker runtime and backing up its stores.
  while ((await db.prepare("SELECT count(*) AS n FROM publish_tasks WHERE status = 'processing'").first()).n > 0) {
    await delay(1000);
  }
  await mf.dispose();
  clearTimeout(deadline);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
