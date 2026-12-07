import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { createDatabaseSnapshot, databaseFingerprint, restoreDatabaseSnapshot, snapshotParts, unlinkSqlite } from './backup-archive.mjs';
import { openLocalConfig, sealLocalConfig } from './backup-crypto.mjs';
import { D1BackupStore } from './backup-d1.mjs';
import { ENV_KEYS } from './backup-runtime-env.mjs';
import { DEFAULT_BACKUP_SCOPES, hasAnyEnabledScope, inspectDatabaseOverview, normalizeScopes } from './backup-scopes.mjs';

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

const AUTO_PRUNE_INTERVAL_MS = 6 * 60 * 60 * 1000;
const AUTO_PRUNE_RETRY_MS = 30 * 60 * 1000;
const VERSIONS_CACHE_TTL_MS = 60 * 1000;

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
    this.state = {
      lastSuccess: null,
      lastDaily: null,
      pending: false,
      lastError: null,
      scopes: { ...DEFAULT_BACKUP_SCOPES },
      paused: false,
      lastBackupSummary: null,
      lastPrunedAt: null,
    };
    this.job = null;
    this.configuring = false;
    this.watcher = null;
    this.lastVersion = null;
    this.lastFingerprint = null;
    this.dirtyAt = null;
    this.retryAfter = 0;
    this.pruneRetryAfter = 0;
    this.ticking = false;
    this.timer = null;
    this.versionsCache = null;
    this.versionsCacheAt = 0;
    this.versionsInflight = null;
  }

  invalidateVersionsCache(nextVersions = null) {
    if (Array.isArray(nextVersions)) {
      this.versionsCache = nextVersions;
      this.versionsCacheAt = Date.now();
    } else {
      this.versionsCache = null;
      this.versionsCacheAt = 0;
    }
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
        throw new Error('云端已有备份，请点击「查询云端备份」并一键拉取恢复，避免覆盖现有备份');
      }
      await atomicWrite(this.configPath, sealLocalConfig(this.encryptionKey, candidate));
      this.config = candidate;
      this.invalidateVersionsCache();
      this.state.pending = true;
      this.state.lastError = null;
      await this.saveState();
      this.dirtyAt = Date.now();
      return this.status();
    } finally { this.configuring = false; }
  }

  scopes() {
    return normalizeScopes(this.state.scopes);
  }

  status() {
    return {
      configured: Boolean(this.config),
      accountId: this.config?.accountId ?? null,
      databaseId: this.config?.databaseId ?? this.defaultDatabaseId,
      running: Boolean(this.job),
      progress: this.progress ?? null,
      ...this.state,
      scopes: this.scopes(),
      paused: Boolean(this.state.paused),
      lastBackupSummary: this.state.lastBackupSummary ?? null,
      pending: Boolean(this.state.pending || this.state.pendingDailyCount),
    };
  }

  overview() {
    return inspectDatabaseOverview(this.dbPath, {
      scopes: this.scopes(),
      paused: Boolean(this.state.paused),
      cloudBytes: this.state.cloudBytes ?? null,
      lastBackupSummary: this.state.lastBackupSummary ?? null,
    });
  }

  async updateScopes(rawScopes) {
    if (this.job || this.configuring) throw new Error('备份操作进行中');
    const next = normalizeScopes(rawScopes);
    if (!hasAnyEnabledScope(next)) {
      throw new Error('请至少保留一项需要备份的数据，如无需备份请使用清空功能');
    }
    this.state.scopes = next;
    if (this.watcher) {
      this.lastFingerprint = databaseFingerprint(this.watcher, next);
    }
    if (this.config && !this.state.paused && (!this.state.lastFingerprint || this.lastFingerprint !== this.state.lastFingerprint)) {
      this.state.pending = true;
      this.dirtyAt = Date.now();
    }
    await this.saveState();
    return this.status();
  }

  async setPaused(paused) {
    if (this.job || this.configuring) throw new Error('备份操作进行中');
    const next = Boolean(paused);
    this.state.paused = next;
    if (next) {
      this.dirtyAt = null;
    } else if (this.config) {
      if (this.watcher) this.lastFingerprint = databaseFingerprint(this.watcher, this.scopes());
      if (!this.state.lastFingerprint || this.lastFingerprint !== this.state.lastFingerprint) {
        this.state.pending = true;
        this.dirtyAt = Date.now();
      }
    }
    await this.saveState();
    return this.status();
  }

  async deleteVersion(versionId) {
    if (this.job || this.configuring) throw new Error('备份操作进行中');
    const store = this.store();
    await store.deleteVersion(versionId);
    this.state.cloudBytes = store.sizeBytes;
    const remaining = await store.listVersions();
    this.invalidateVersionsCache(remaining);
    if (this.state.lastVersionId === versionId) {
      const latest = remaining[0] ?? null;
      if (latest) {
        this.state.lastVersionId = latest.id;
        this.state.lastSnapshotAt = latest.createdAt;
        this.state.lastBackupSummary = latest.summary ?? null;
      } else {
        this.state.lastVersionId = null;
        this.state.lastSnapshotAt = null;
        this.state.lastSuccess = null;
        this.state.lastDaily = null;
        this.state.lastCapturedDaily = null;
        this.state.lastFingerprint = null;
        this.state.lastBackupSummary = null;
      }
    }
    await this.saveState();
    return { status: this.status(), versions: remaining };
  }

  async clearPendingDailyFiles() {
    const pendingNames = await this.pendingDailySnapshots();
    for (const name of pendingNames) {
      const metadataPath = path.join(this.dailyDir, name);
      try {
        const pending = await this.loadPendingDaily(name);
        await unlinkSqlite(pending.snapshot.snapshotPath);
      } catch {}
      await unlink(metadataPath).catch(() => {});
    }
  }

  async clearCloud({ mode = 'clear_only' } = {}) {
    if (mode !== 'clear_only' && mode !== 'rebuild') throw new Error('无效的清空模式');
    if (this.job || this.configuring) throw new Error('备份操作进行中');
    if (mode === 'rebuild' && !hasAnyEnabledScope(this.scopes())) {
      throw new Error('请至少保留一项需要备份的数据');
    }
    const store = this.store();
    await store.initialize();
    await store.clearAll();
    await this.clearPendingDailyFiles();
    this.state.lastSuccess = null;
    this.state.lastSnapshotAt = null;
    this.state.lastVersionId = null;
    this.state.lastDaily = null;
    this.state.lastCapturedDaily = null;
    this.state.lastFingerprint = null;
    this.state.lastBackupSummary = null;
    this.state.lastError = null;
    this.state.pendingDailyCount = 0;
    this.state.cloudBytes = store.sizeBytes;
    this.invalidateVersionsCache(mode === 'clear_only' ? [] : null);
    if (mode === 'clear_only') {
      this.state.paused = true;
      this.state.pending = false;
      this.dirtyAt = null;
      await this.saveState();
      return { status: this.status(), versions: [] };
    }
    this.state.paused = false;
    this.state.pending = true;
    this.dirtyAt = null;
    await this.saveState();
    this.run('daily').catch(() => { this.dirtyAt = Date.now(); this.retryAfter = Date.now() + 30000; });
    return { accepted: true, status: this.status() };
  }

  async listVersions({ fresh = false } = {}) {
    if (!fresh && this.versionsCache && Date.now() - this.versionsCacheAt < VERSIONS_CACHE_TTL_MS) {
      return this.versionsCache;
    }
    if (!fresh && this.versionsInflight) {
      return await this.versionsInflight;
    }
    const promise = this.store().listVersions().then((versions) => {
      if (this.config) this.invalidateVersionsCache(versions);
      return versions;
    });
    if (!fresh) {
      this.versionsInflight = promise;
    }
    try {
      return await promise;
    } finally {
      if (this.versionsInflight === promise) {
        this.versionsInflight = null;
      }
    }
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
    const snapshot = pending?.snapshot ?? await createDatabaseSnapshot(dbPath, this.workDir, this.runtimeSnapshot(), this.scopes());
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
      this.invalidateVersionsCache();
      this.state.lastPrunedAt = Date.now();
      this.state.lastSuccess = Date.now();
      if (!this.state.lastSnapshotAt || version.createdAt >= this.state.lastSnapshotAt) {
        this.state.lastSnapshotAt = version.createdAt;
        this.state.lastVersionId = version.id;
        if (snapshot.summary) this.state.lastBackupSummary = snapshot.summary;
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
    const snapshot = await createDatabaseSnapshot(this.dbPath, this.workDir, this.runtimeSnapshot(), this.scopes());
    try {
      const metadata = {
        capturedAt: Date.now(),
        snapshotFile: path.basename(snapshot.snapshotPath),
        header: snapshot.header.toString('base64'),
        manifest: snapshot.manifest,
        fingerprint: snapshot.fingerprint,
        summary: snapshot.summary ?? null,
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
        summary: metadata.summary ?? null,
      },
    };
  }

  async run(kind = 'manual', pending = null) {
    if (!this.config) throw new Error('请先配置 Cloudflare 备份');
    if (!pending && !hasAnyEnabledScope(this.scopes())) {
      throw new Error('请至少保留一项需要备份的数据，或使用清空云端备份功能');
    }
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
        this.invalidateVersionsCache();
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

  async discover({ accountId, databaseId, token }) {
    const candidate = {
      accountId: accountId?.trim(),
      databaseId: databaseId?.trim(),
      token: token?.trim() || this.config?.token,
    };
    const store = this.storeFactory(candidate);
    const result = await store.probe();
    return {
      accountId: candidate.accountId,
      databaseId: candidate.databaseId,
      ...result,
    };
  }

  async bootstrapRestore({ accountId, databaseId, token, versionId }) {
    if (this.job || this.configuring) throw new Error('备份操作进行中');
    this.configuring = true;
    try {
      const candidate = {
        accountId: accountId?.trim(),
        databaseId: databaseId?.trim(),
        token: token?.trim() || this.config?.token,
      };
      const store = this.storeFactory(candidate);
      const probe = await store.probe();
      if (!probe.versions.length) throw new Error('云端没有可恢复的备份');
      const targetVersionId = versionId?.trim() || (await store.latestVersionId()) || probe.versions[0]?.id;
      if (!targetVersionId) throw new Error('云端没有可恢复的备份');
      const versionMeta = await store.getVersion(targetVersionId);
      this.state.lastError = null;

      this.job = (async () => {
        const destination = path.join(this.workDir, `${randomUUID()}.restore.sqlite`);
        try {
          this.progress = { stage: 'restoring', completed: 0, total: versionMeta.manifest.parts };
          await mkdir(this.workDir, { recursive: true, mode: 0o700 });
          const result = await restoreDatabaseSnapshot(store, targetVersionId, destination, {
            onProgress: (completed, total) => { this.progress = { stage: 'restoring', completed, total }; },
          });
          await this.callbacks.restore({ destination, runtime: result.runtime, version: result.version });
          await atomicWrite(this.configPath, sealLocalConfig(this.encryptionKey, candidate));
          this.config = candidate;
          this.invalidateVersionsCache();
          await this.clearPendingDailyFiles();
          const latestId = await store.latestVersionId();
          const restoredScopes = normalizeScopes(result.version.manifest?.scopes ?? this.state.scopes);
          this.state.scopes = restoredScopes;
          this.state.paused = false;
          this.state.lastError = null;
          this.state.cloudBytes = store.sizeBytes;
          this.state.lastPrunedAt = Date.now();
          this.state.pendingDailyCount = 0;
          this.state.lastRestore = { versionId: targetVersionId, completedAt: Date.now() };
          if (targetVersionId === latestId) {
            this.state.lastSuccess = Date.now();
            this.state.lastSnapshotAt = result.version.createdAt;
            this.state.lastVersionId = targetVersionId;
            this.state.lastBackupSummary = result.version.manifest?.summary ?? null;
            if (result.version.kind === 'daily') {
              this.state.lastDaily = chinaDate(result.version.createdAt);
              this.state.lastCapturedDaily = this.state.lastDaily;
            }
            const fp = this.watcher ? databaseFingerprint(this.watcher, restoredScopes) : null;
            this.lastFingerprint = fp;
            this.state.lastFingerprint = fp;
            this.state.pending = false;
            this.dirtyAt = null;
          } else {
            this.state.lastFingerprint = null;
            this.state.pending = true;
            this.dirtyAt = Date.now();
          }
          await this.saveState();
          return { success: true, versionId: targetVersionId };
        } catch (error) {
          this.state.lastError = error instanceof Error ? error.message : '恢复失败';
          await this.saveState().catch(() => {});
          throw error;
        } finally {
          this.progress = null;
          this.job = null;
          await unlinkSqlite(destination);
        }
      })();
      this.job.catch(() => {});
      return { accepted: true, versionId: targetVersionId, status: this.status() };
    } finally {
      this.configuring = false;
    }
  }

  start() {
    if (this.timer) return;
    this.watcher = new DatabaseSync(this.dbPath, { readOnly: true });
    this.watcher.exec('PRAGMA busy_timeout = 5000');
    this.lastVersion = this.watcher.prepare('PRAGMA data_version').get().data_version;
    this.lastFingerprint = databaseFingerprint(this.watcher, this.scopes());
    if (this.config && !this.job && !this.state.paused) {
      if (!this.state.lastFingerprint || this.state.lastFingerprint !== this.lastFingerprint) {
        this.state.pending = true;
        this.dirtyAt ??= Date.now();
      } else if (this.state.pending) {
        this.state.pending = false;
        this.dirtyAt = null;
      }
    }
    this.timer = setInterval(async () => {
      if (this.ticking || !this.config || this.state.paused || this.callbacks.isMaintenance()) return;
      this.ticking = true;
      try {
        const version = this.watcher.prepare('PRAGMA data_version').get().data_version;
        if (version !== this.lastVersion) {
          const fingerprint = databaseFingerprint(this.watcher, this.scopes());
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
        } else if (
          !this.job
          && !this.configuring
          && Date.now() >= this.pruneRetryAfter
          && Date.now() - (this.state.lastPrunedAt ?? 0) >= AUTO_PRUNE_INTERVAL_MS
        ) {
          try {
            const store = this.store();
            await store.prune();
            this.invalidateVersionsCache();
            if (store.sizeBytes !== null) this.state.cloudBytes = store.sizeBytes;
            this.state.lastPrunedAt = Date.now();
            this.pruneRetryAfter = 0;
            await this.saveState();
          } catch {
            this.pruneRetryAfter = Date.now() + AUTO_PRUNE_RETRY_MS;
          }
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
