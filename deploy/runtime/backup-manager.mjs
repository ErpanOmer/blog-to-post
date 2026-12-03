import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { createDatabaseSnapshot, databaseFingerprint, restoreDatabaseSnapshot, snapshotParts, unlinkSqlite } from './backup-archive.mjs';
import { openLocalConfig, sealLocalConfig } from './backup-crypto.mjs';
import { D1BackupStore } from './backup-d1.mjs';
import { ENV_KEYS } from './backup-runtime-env.mjs';

async function atomicWrite(file, contents) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, contents, { mode: 0o600, flag: 'wx' });
    await rename(temporary, file);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

export function chinaDate(now = Date.now()) {
  return new Date(now + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export class BackupManager {
  constructor({ dataDir, dbPath, encryptionKey, defaultDatabaseId = null, runtimeEnv = process.env, callbacks, storeFactory = (config) => new D1BackupStore(config) }) {
    this.dataDir = dataDir;
    this.dir = path.join(dataDir, 'backup');
    this.configPath = path.join(this.dir, 'config.enc');
    this.statePath = path.join(this.dir, 'state.json');
    this.workDir = path.join(this.dir, 'work');
    this.dailyDir = path.join(this.dir, 'daily');
    this.dbPath = dbPath;
    this.encryptionKey = encryptionKey;
    this.defaultDatabaseId = defaultDatabaseId;
    this.runtimeEnv = runtimeEnv;
    this.callbacks = callbacks;
    this.storeFactory = storeFactory;
    this.config = null;
    this.state = { lastSuccess: null, lastDaily: null, pending: false, lastError: null };
    this.job = null;
    this.configuring = false;
    this.watcher = null;
    this.lastVersion = null;
    this.lastFingerprint = null;
    this.dirtyAt = null;
    this.retryAfter = 0;
    this.ticking = false;
    this.timer = null;
  }

  async cleanupOrphanedWorkFiles() {
    let entries;
    try { entries = await readdir(this.workDir); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    const existing = new Set(entries);
    for (const entry of entries) {
      if (!entry.endsWith('.sqlite-wal') && !entry.endsWith('.sqlite-shm')) continue;
      const base = entry.slice(0, -4);
      if (!existing.has(base)) await unlink(path.join(this.workDir, entry)).catch(() => {});
    }
  }

  async load() {
    await this.cleanupOrphanedWorkFiles();
    try {
      const text = await readFile(this.configPath, 'utf8');
      this.config = openLocalConfig(this.encryptionKey, text);
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('无法读取备份配置，请检查服务器加密密钥');
    }
    try {
      const state = JSON.parse(await readFile(this.statePath, 'utf8'));
      this.state = { ...this.state, ...state };
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('无法读取备份状态');
    }
    if (this.config) {
      this.state.pendingDailyCount = (await this.pendingDailySnapshots()).length;
    }
  }

  store() {
    if (!this.config) throw new Error('请先配置 Cloudflare 备份');
    return this.storeFactory(this.config);
  }

  async saveState() {
    await atomicWrite(this.statePath, JSON.stringify(this.state));
  }

  async configure({ accountId, databaseId, token }) {
    if (this.job || this.configuring) throw new Error('备份操作进行中');
    if (this.config && (accountId !== this.config.accountId || databaseId !== this.config.databaseId)) {
      throw new Error('已有备份配置，请使用灾难恢复工具迁移到其他数据库');
    }
    this.configuring = true;
    try {
      const candidate = { accountId, databaseId, token: token?.trim() || this.config?.token };
      const store = this.storeFactory(candidate);
      await store.initialize();
      if (!this.config && (await store.listVersions()).length) {
        throw new Error('云端已有备份，请先使用灾难恢复工具恢复，避免覆盖现有备份');
      }
      await atomicWrite(this.configPath, sealLocalConfig(this.encryptionKey, candidate));
      this.config = candidate;
      this.state.pending = true;
      this.state.lastError = null;
      await this.saveState();
      this.dirtyAt = Date.now();
      return this.status();
    } finally { this.configuring = false; }
  }

  status() {
    return {
      configured: Boolean(this.config),
      accountId: this.config?.accountId ?? null,
      databaseId: this.config?.databaseId ?? this.defaultDatabaseId,
      running: Boolean(this.job),
      progress: this.progress ?? null,
      ...this.state,
      pending: Boolean(this.state.pending || this.state.pendingDailyCount),
    };
  }

  async listVersions() {
    return await this.store().listVersions();
  }

  runtimeSnapshot() {
    const env = {};
    for (const key of ENV_KEYS) {
      if (typeof this.runtimeEnv[key] === 'string') env[key] = this.runtimeEnv[key];
    }
    const { accountId, databaseId } = this.config;
    const config = { accountId, databaseId };
    return { env, config, dbRelativePath: path.relative(this.dataDir, this.dbPath).replaceAll('\\', '/') };
  }

  async uploadAndVerify(dbPath, kind, pending = null) {
    const store = this.store();
    const snapshot = pending?.snapshot ?? await createDatabaseSnapshot(dbPath, this.workDir, this.runtimeSnapshot());
    const verifyPath = path.join(this.workDir, `${randomUUID()}.verify.sqlite`);
    let completed = false;
    try {
      await store.prune();
      this.progress = { stage: 'uploading', completed: 0, total: snapshot.manifest.parts };
      const version = await store.createVersion({
        kind,
        manifest: snapshot.manifest,
        parts: snapshotParts(snapshot),
        capturedAt: pending?.capturedAt,
        onProgress: (completed) => { this.progress = { stage: 'uploading', completed, total: snapshot.manifest.parts }; },
      });
      this.progress = { stage: 'verifying', completed: 0, total: snapshot.manifest.parts };
      await restoreDatabaseSnapshot(store, version.id, verifyPath, {
        allowStaged: true,
        onProgress: (completed, total) => { this.progress = { stage: 'verifying', completed, total }; },
      });
      await store.commitVersion(version.id);
      await store.prune();
      this.state.lastSuccess = Date.now();
      if (!this.state.lastSnapshotAt || version.createdAt >= this.state.lastSnapshotAt) {
        this.state.lastSnapshotAt = version.createdAt;
        this.state.lastVersionId = version.id;
        if (snapshot.fingerprint) {
          this.state.lastFingerprint = snapshot.fingerprint;
          if (!pending && this.lastFingerprint === snapshot.fingerprint) {
            this.state.pending = false;
            this.dirtyAt = null;
          }
        }
      }
      this.state.cloudBytes = store.sizeBytes;
      if (kind === 'daily') {
        this.state.lastDaily = chinaDate(version.createdAt);
        if (!pending) this.state.lastCapturedDaily = this.state.lastDaily;
      }
      this.state.lastError = null;
      this.retryAfter = 0;
      completed = true;
      return version;
    } finally {
      this.state.cloudBytes = store.sizeBytes;
      try {
        if (pending && completed) {
          await unlink(pending.metadataPath);
          this.state.pendingDailyCount = (await this.pendingDailySnapshots()).length;
          await unlinkSqlite(snapshot.snapshotPath);
        } else if (!pending) {
          await unlinkSqlite(snapshot.snapshotPath);
        }
      } finally { await unlinkSqlite(verifyPath); }
    }
  }

  async pendingDailySnapshots() {
    let files;
    try { files = await readdir(this.dailyDir); }
    catch (error) { if (error.code === 'ENOENT') return []; throw error; }
    return files.filter((name) => /^\d{4}-\d{2}-\d{2}\.enc$/.test(name)).sort();
  }

  async captureDaily(day) {
    await mkdir(this.dailyDir, { recursive: true, mode: 0o700 });
    const metadataPath = path.join(this.dailyDir, `${day}.enc`);
    if ((await this.pendingDailySnapshots()).includes(`${day}.enc`)) {
      this.state.lastCapturedDaily = day;
      return;
    }
    const snapshot = await createDatabaseSnapshot(this.dbPath, this.workDir, this.runtimeSnapshot());
    try {
      const metadata = {
        capturedAt: Date.now(),
        snapshotFile: path.basename(snapshot.snapshotPath),
        header: snapshot.header.toString('base64'),
        manifest: snapshot.manifest,
        fingerprint: snapshot.fingerprint,
      };
      await atomicWrite(metadataPath, sealLocalConfig(this.encryptionKey, metadata));
      this.state.lastCapturedDaily = day;
      this.state.pendingDailyCount = (await this.pendingDailySnapshots()).length;
      await this.saveState();
    } catch (error) {
      await unlinkSqlite(snapshot.snapshotPath);
      throw error;
    }
  }

  async loadPendingDaily(name) {
    const metadataPath = path.join(this.dailyDir, name);
    const metadata = openLocalConfig(this.encryptionKey, await readFile(metadataPath, 'utf8'));
    if (!/^[a-f0-9-]{36}\.sqlite$/i.test(metadata.snapshotFile ?? '') || !Number.isSafeInteger(metadata.capturedAt)) {
      throw new Error('本地每日备份清单无效');
    }
    return {
      metadataPath,
      capturedAt: metadata.capturedAt,
      snapshot: {
        snapshotPath: path.join(this.workDir, metadata.snapshotFile),
        header: Buffer.from(metadata.header, 'base64'),
        manifest: metadata.manifest,
        fingerprint: metadata.fingerprint ?? null,
      },
    };
  }

  async run(kind = 'manual', pending = null) {
    if (!this.config) throw new Error('请先配置 Cloudflare 备份');
    if (this.job) return this.job;
    this.job = (async () => {
      try {
        if (!pending) this.state.pending = false;
        await this.saveState();
        await this.store().initialize();
        const result = pending
          ? await this.uploadAndVerify(this.dbPath, kind, pending)
          : await this.callbacks.withUnifiedStorage(async (dbPath) => await this.uploadAndVerify(dbPath, kind));
        await this.saveState();
        return result;
      } catch (error) {
        this.state.pending = true;
        this.state.lastError = error instanceof Error ? error.message : '备份失败';
        await this.saveState().catch(() => {});
        throw error;
      } finally {
        this.progress = null;
        this.job = null;
      }
    })();
    return this.job;
  }

  async stageRestore(versionId, options = {}) {
    const store = this.store();
    const version = await store.getVersion(versionId);
    const destination = path.join(this.workDir, `${randomUUID()}.restore.sqlite`);
    await mkdir(this.workDir, { recursive: true, mode: 0o700 });
    try {
      const result = await restoreDatabaseSnapshot(store, versionId, destination, options);
      return { destination, runtime: result.runtime, version };
    } catch (error) {
      await unlinkSqlite(destination);
      throw error;
    }
  }

  async verify(versionId) {
    if (this.job) throw new Error('备份操作进行中');
    this.job = (async () => {
      const staged = await this.stageRestore(versionId);
      await unlinkSqlite(staged.destination);
      return { success: true, version: staged.version.id };
    })();
    try { return await this.job; } finally { this.job = null; }
  }

  async restore(versionId) {
    if (this.job) throw new Error('备份操作进行中');
    this.job = (async () => {
      let staged;
      try {
        this.progress = { stage: 'restoring', completed: 0, total: 1 };
        staged = await this.stageRestore(versionId, {
          onProgress: (completed, total) => { this.progress = { stage: 'restoring', completed, total }; },
        });
        await this.callbacks.restore(staged);
        this.state.pending = true;
        this.state.lastFingerprint = null;
        this.dirtyAt = Date.now();
        this.state.lastError = null;
        this.state.lastRestore = { versionId, completedAt: Date.now() };
        await this.saveState();
        return { success: true };
      } catch (error) {
        this.state.lastError = error instanceof Error ? error.message : '恢复失败';
        await this.saveState();
        throw error;
      } finally {
        this.progress = null;
        if (staged) await unlinkSqlite(staged.destination);
      }
    })();
    try { return await this.job; } finally { this.job = null; }
  }

  start() {
    if (this.timer) return;
    this.watcher = new DatabaseSync(this.dbPath, { readOnly: true });
    this.watcher.exec('PRAGMA busy_timeout = 5000');
    this.lastVersion = this.watcher.prepare('PRAGMA data_version').get().data_version;
    this.lastFingerprint = databaseFingerprint(this.watcher);
    if (this.config && !this.job) {
      if (!this.state.lastFingerprint || this.state.lastFingerprint !== this.lastFingerprint) {
        this.state.pending = true;
        this.dirtyAt ??= Date.now();
      } else if (this.state.pending) {
        this.state.pending = false;
        this.dirtyAt = null;
      }
    }
    this.timer = setInterval(async () => {
      if (this.ticking || !this.config || this.callbacks.isMaintenance()) return;
      this.ticking = true;
      try {
        const version = this.watcher.prepare('PRAGMA data_version').get().data_version;
        if (version !== this.lastVersion) {
          const fingerprint = databaseFingerprint(this.watcher);
          this.lastVersion = version;
          if (fingerprint !== this.lastFingerprint) {
            this.lastFingerprint = fingerprint;
            if (fingerprint !== this.state.lastFingerprint) {
              this.state.pending = true;
              this.dirtyAt ??= Date.now();
            }
          }
        }
        const day = chinaDate();
        const unified = Boolean(this.watcher.prepare("SELECT 1 FROM app_storage_migrations WHERE name = 'legacy-kv-r2-to-d1-v1'").get());
        if (!this.job && unified && this.state.lastCapturedDaily !== day) await this.captureDaily(day);
        const pendingDaily = unified ? await this.pendingDailySnapshots() : [];
        const realtimeDue = this.state.pending && this.dirtyAt && Date.now() - this.dirtyAt >= 5000;
        const initialDue = !unified && this.state.lastDaily !== day && (!this.dirtyAt || Date.now() - this.dirtyAt >= 5000);
        if (!this.job && Date.now() >= this.retryAfter && (realtimeDue || pendingDaily.length || initialDue)) {
          const pending = !realtimeDue && pendingDaily.length ? await this.loadPendingDaily(pendingDaily[0]) : null;
          if (!pending) this.dirtyAt = null;
          const kind = pending || !unified ? 'daily' : 'realtime';
          this.run(kind, pending).catch(() => { this.dirtyAt = Date.now(); this.retryAfter = Date.now() + 30000; });
        }
      } catch {
        this.state.lastError = '备份变更监听失败';
      } finally { this.ticking = false; }
    }, 2000);
    this.timer.unref();
  }

  closeWatcher() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.watcher) this.watcher.close();
    this.watcher = null;
  }
}
