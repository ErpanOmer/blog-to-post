import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDatabaseSnapshot, databaseFingerprint, restoreDatabaseSnapshot, snapshotParts, unlinkSqlite } from '../runtime/backup-archive.mjs';
import { openLocalConfig, sealLocalConfig } from '../runtime/backup-crypto.mjs';
import { D1BackupStore } from '../runtime/backup-d1.mjs';
import { BackupManager, chinaDate } from '../runtime/backup-manager.mjs';
import { prepareRecoveredDatabase } from '../runtime/backup-recovery.mjs';
import { beginDatabaseSwap, recoverInterruptedSwap } from '../runtime/backup-swap.mjs';
import { importSQLiteToD1 } from '../runtime/d1-import.mjs';
import { applyRuntimeOverride, ENV_KEYS, sealRuntimeOverride } from '../runtime/backup-runtime-env.mjs';
import { restoreToDirectory } from '../runtime/backup-disaster.mjs';

test('local backup credentials are authenticated and encrypted', () => {
  const key = randomBytes(32).toString('hex');
  const value = { token: 'private-test-token', marker: 1 };
  const sealed = sealLocalConfig(key, value);
  assert.equal(sealed.includes(value.token), false);
  assert.deepEqual(openLocalConfig(key, sealed), value);
  assert.throws(() => openLocalConfig(randomBytes(32).toString('hex'), sealed));
});

test('daily backup date changes at midnight in Shanghai', () => {
  assert.equal(chinaDate(Date.parse('2026-12-01T15:59:59Z')), '2026-12-01');
  assert.equal(chinaDate(Date.parse('2026-12-01T16:00:00Z')), '2026-12-02');
});

test('interrupted uploads never replace the last verified backup', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE existing_data (value TEXT); INSERT INTO existing_data VALUES ('preserved');");
  let failReferences = false;
  const fetchImpl = async (_url, options) => {
    const body = JSON.parse(options.body);
    const commands = body.batch ?? [body];
    if (failReferences && commands.some((command) => command.sql.startsWith('INSERT INTO btp_backup_refs'))) throw new Error('offline');
    try {
      if (body.batch) db.exec('BEGIN');
      const result = commands.map(({ sql, params = [] }) => ({ success: true, results: db.prepare(sql).all(...params), meta: {} }));
      if (body.batch) db.exec('COMMIT');
      return new Response(JSON.stringify({ success: true, result }), { status: 200 });
    } catch (error) {
      if (body.batch) db.exec('ROLLBACK');
      throw error;
    }
  };
  const store = new D1BackupStore({ accountId: 'a'.repeat(32), databaseId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', token: 'test-token', fetchImpl });
  const parts = [Buffer.from('database'), Buffer.from('runtime settings')];
  try {
    await store.initialize();
    db.prepare("UPDATE btp_backup_meta SET value = 'blog-to-post-encrypted-backup-v1' WHERE key = 'format'").run();
    await store.initialize();
    assert.equal(db.prepare("SELECT value FROM btp_backup_meta WHERE key = 'format'").get().value, 'blog-to-post-backup-v2');
    const first = await store.createVersion({ kind: 'daily', manifest: { parts: 2 }, parts });
    assert.deepEqual((await Array.fromAsync(store.readVersion(first.id, { allowStaged: true }))).map((value) => Buffer.from(value)), parts);
    await store.commitVersion(first.id);
    db.prepare("UPDATE btp_backup_meta SET value = 'blog-to-post-encrypted-backup-v1' WHERE key = 'format'").run();
    await assert.rejects(() => store.initialize(), /旧版加密备份/);
    assert.equal(db.prepare('SELECT count(*) AS n FROM btp_backup_versions').get().n, 1);
    db.prepare("UPDATE btp_backup_meta SET value = 'blog-to-post-backup-v2' WHERE key = 'format'").run();
    assert.deepEqual((await Array.fromAsync(store.readVersion(first.id))).map((value) => Buffer.from(value)), parts);
    assert.equal(db.prepare('SELECT version_id FROM btp_backup_head').get().version_id, first.id);
    failReferences = true;
    await assert.rejects(() => store.createVersion({ kind: 'realtime', manifest: { parts: 2 }, parts }));
    assert.equal(db.prepare('SELECT version_id FROM btp_backup_head').get().version_id, first.id);
    assert.equal(db.prepare('SELECT value FROM existing_data').get().value, 'preserved');
    assert.equal((await store.listVersions()).length, 1);
    failReferences = false;
    store.sizeBytes = 450000000;
    await assert.rejects(() => store.createVersion({ kind: 'realtime', manifest: { parts: 2 }, parts }), /空间不足/);
    assert.equal(db.prepare('SELECT version_id FROM btp_backup_head').get().version_id, first.id);
    store.sizeBytes = null;
    const older = await store.createVersion({ kind: 'daily', capturedAt: 1, manifest: { parts: 2 }, parts });
    await store.commitVersion(older.id);
    assert.equal(db.prepare('SELECT version_id FROM btp_backup_head').get().version_id, first.id);
    await store.prune();
    assert.equal((await store.listVersions()).length, 1);
    assert.deepEqual((await Array.fromAsync(store.readVersion(first.id))).map((value) => Buffer.from(value)), parts);
    db.prepare('UPDATE btp_backup_chunks SET payload = ? WHERE id = (SELECT chunk_id FROM btp_backup_refs WHERE version_id = ? AND part_index = 0)').run('corrupted', first.id);
    await assert.rejects(() => Array.fromAsync(store.readVersion(first.id)), /分片校验失败/);
  } finally {
    db.close();
  }
});

test('an interrupted database replacement restores the original files', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'blog-swap-test-'));
  const dbPath = path.join(dir, 'd1', 'store.sqlite');
  const rollback = path.join(dir, 'backup', 'rollback', 'test');
  const replacement = `${dbPath}.test.new`;
  try {
    await mkdir(path.dirname(dbPath), { recursive: true });
    await mkdir(rollback, { recursive: true });
    await writeFile(dbPath, 'original');
    await writeFile(replacement, 'replacement');
    await beginDatabaseSwap(dir, dbPath, replacement, rollback);
    await rename(dbPath, path.join(rollback, 'original.sqlite'));
    await rename(replacement, dbPath);
    await writeFile(`${dbPath}-wal`, 'new-wal');
    assert.equal(await recoverInterruptedSwap(dir), true);
    assert.equal(await readFile(dbPath, 'utf8'), 'original');
    await assert.rejects(() => readFile(`${dbPath}-wal`));
    assert.equal(await recoverInterruptedSwap(dir), false);
  } finally {
    assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
    await rm(dir, { recursive: true, force: true });
  }
});

test('restored runtime credentials survive a process restart with the server base key', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'blog-env-test-'));
  const dbPath = path.join(dir, 'data.sqlite');
  const db = new DatabaseSync(dbPath);
  const oldEnvironment = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  const base = { ENCRYPTION_KEY: 'ab'.repeat(32), ENVIRONMENT: 'production' };
  const restored = { ENCRYPTION_KEY: 'cd'.repeat(32), ENVIRONMENT: 'production', WECHAT_RELAY_BASE_URL: 'https://relay.example' };
  try {
    db.exec('CREATE TABLE app_runtime_override (id INTEGER PRIMARY KEY, value TEXT NOT NULL)');
    db.prepare('INSERT INTO app_runtime_override VALUES (1, ?)').run(sealRuntimeOverride(restored, base.ENCRYPTION_KEY));
    db.close();
    applyRuntimeOverride(dbPath, base, base.ENCRYPTION_KEY);
    assert.equal(process.env.ENCRYPTION_KEY, restored.ENCRYPTION_KEY);
    assert.equal(process.env.WECHAT_RELAY_BASE_URL, restored.WECHAT_RELAY_BASE_URL);
    applyRuntimeOverride(dbPath, base, base.ENCRYPTION_KEY);
    assert.equal(process.env.ENCRYPTION_KEY, restored.ENCRYPTION_KEY);
    assert.throws(() => applyRuntimeOverride(dbPath, base, 'ef'.repeat(32)));
  } finally {
    for (const key of ENV_KEYS) {
      if (oldEnvironment[key] === undefined) delete process.env[key];
      else process.env[key] = oldEnvironment[key];
    }
    assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
    await rm(dir, { recursive: true, force: true });
  }
});

test('D1 import preserves backup tables and refuses to overwrite business data', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'blog-import-test-'));
  const sourcePath = path.join(dir, 'source.sqlite');
  const source = new DatabaseSync(sourcePath);
  source.exec("CREATE TABLE z_parent (id TEXT PRIMARY KEY, label TEXT); CREATE TABLE a_child (id TEXT PRIMARY KEY, parent_id TEXT REFERENCES z_parent(id)); INSERT INTO z_parent VALUES ('p','中文'); INSERT INTO a_child VALUES ('c','p');");
  source.close();
  const cloud = new DatabaseSync(':memory:');
  cloud.exec("PRAGMA foreign_keys = ON; CREATE TABLE btp_backup_meta (key TEXT PRIMARY KEY, value TEXT); INSERT INTO btp_backup_meta VALUES ('format','preserved');");
  const fetchImpl = async (_url, options) => {
    const body = JSON.parse(options.body);
    const commands = body.batch ?? [body];
    if (body.batch) cloud.exec('BEGIN');
    try {
      const result = commands.map(({ sql, params = [] }) => ({ success: true, results: cloud.prepare(sql).all(...params), meta: {} }));
      if (body.batch) cloud.exec('COMMIT');
      return new Response(JSON.stringify({ success: true, result }), { status: 200 });
    } catch (error) {
      if (body.batch) cloud.exec('ROLLBACK');
      throw error;
    }
  };
  const store = new D1BackupStore({ accountId: 'a'.repeat(32), databaseId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', token: 'test-token', fetchImpl });
  try {
    const result = await importSQLiteToD1(sourcePath, store);
    assert.equal(result.length, 2);
    assert.equal(cloud.prepare('SELECT label FROM z_parent').get().label, '中文');
    assert.equal(cloud.prepare('SELECT value FROM btp_backup_meta').get().value, 'preserved');
    await assert.rejects(() => importSQLiteToD1(sourcePath, store), /目标 D1 包含业务表/);
  } finally {
    cloud.close();
    assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
    await rm(dir, { recursive: true, force: true });
  }
});

test('a complete snapshot can be verified and restored without replaying scheduled tasks', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'blog-backup-test-'));
  const dataDir = path.join(dir, 'data');
  const sourcePath = path.join(dataDir, 'd1', 'miniflare-D1DatabaseObject', `${'a'.repeat(64)}.sqlite`);
  await mkdir(path.dirname(sourcePath), { recursive: true });
  const cloudDb = new DatabaseSync(':memory:');
  const source = new DatabaseSync(sourcePath);
  source.exec(await readFile(new URL('../../src/worker/schema.sql', import.meta.url), 'utf8'));
  source.exec("INSERT INTO app_storage_migrations VALUES ('legacy-kv-r2-to-d1-v1', 1, '{}'); INSERT INTO articles (id,title,content,platform,status,createdAt,updatedAt) VALUES ('a','标题','正文','zhihu','draft',1,1); INSERT INTO publish_tasks (id,type,status,articleIds,accountConfigs,totalSteps,createdAt,updatedAt,scheduleTime) VALUES ('task','scheduled','pending','[]','[]',1,1,1,1);");
  source.close();
  let offline = false;
  const fetchImpl = async (_url, options) => {
    if (offline) throw new Error('offline');
    const body = JSON.parse(options.body);
    const commands = body.batch ?? [body];
    if (body.batch) cloudDb.exec('BEGIN');
    try {
      const result = commands.map(({ sql, params = [] }) => ({ success: true, results: cloudDb.prepare(sql).all(...params), meta: { size_after: 1000 } }));
      if (body.batch) cloudDb.exec('COMMIT');
      return new Response(JSON.stringify({ success: true, result }), { status: 200 });
    } catch (error) {
      if (body.batch) cloudDb.exec('ROLLBACK');
      throw error;
    }
  };
  let restored = false;
  const manager = new BackupManager({
    dataDir, dbPath: sourcePath, encryptionKey: 'ab'.repeat(32),
    runtimeEnv: { ENCRYPTION_KEY: 'ab'.repeat(32), ENVIRONMENT: 'production' },
    storeFactory: (config) => new D1BackupStore({ ...config, fetchImpl }),
    callbacks: {
      isMaintenance: () => false,
      withUnifiedStorage: async (upload) => upload(sourcePath),
      restore: async ({ destination }) => {
        prepareRecoveredDatabase(destination);
        const result = new DatabaseSync(destination, { readOnly: true });
        try {
          assert.equal(result.prepare("SELECT content FROM articles WHERE id = 'a'").get().content, '正文');
          assert.equal(result.prepare("SELECT status FROM publish_tasks WHERE id = 'task'").get().status, 'cancelled');
          restored = true;
        } finally { result.close(); }
      },
    },
  });
  try {
    await manager.load();
    await manager.configure({ accountId: 'a'.repeat(32), databaseId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', token: 'test-token' });
    const version = await manager.run('daily');
    assert.equal((await manager.listVersions())[0].id, version.id);
    await manager.captureDaily('2026-12-02');
    const pendingName = (await manager.pendingDailySnapshots())[0];
    const pending = await manager.loadPendingDaily(pendingName);
    offline = true;
    await assert.rejects(() => manager.run('daily', pending));
    assert.equal((await manager.pendingDailySnapshots()).length, 1);
    offline = false;
    await manager.run('daily', pending);
    assert.equal((await manager.pendingDailySnapshots()).length, 0);
    assert.equal((await manager.verify(version.id)).success, true);
    await manager.restore(version.id);
    assert.equal(restored, true);
    const disaster = await restoreToDirectory({
      store: manager.store(), selected: version.id, token: 'replacement-token',
      accountId: 'a'.repeat(32), databaseId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', output: path.join(dir, 'recovered'),
    });
    const recoveredDb = new DatabaseSync(disaster.dbPath, { readOnly: true });
    try { assert.equal(recoveredDb.prepare("SELECT status FROM publish_tasks WHERE id = 'task'").get().status, 'cancelled'); }
    finally { recoveredDb.close(); }
    const recoveredEnv = await readFile(path.join(disaster.output, 'runtime.env'), 'utf8');
    assert.match(recoveredEnv, /ENVIRONMENT=production/);
    const recoveredConfig = openLocalConfig('ab'.repeat(32), await readFile(path.join(disaster.output, 'data', 'backup', 'config.enc'), 'utf8'));
    assert.equal(recoveredConfig.token, 'replacement-token');
    assert.equal('dataKey' in recoveredConfig, false);
  } finally {
    cloudDb.close();
    assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
    await rm(dir, { recursive: true, force: true });
  }
});

test('databaseFingerprint ignores _cf_METADATA updates and detects business data changes', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec("CREATE TABLE _cf_METADATA (key INTEGER PRIMARY KEY, value INTEGER); INSERT INTO _cf_METADATA VALUES (2, 1); CREATE TABLE articles (id TEXT PRIMARY KEY, title TEXT); INSERT INTO articles VALUES ('1', '初始标题');");
    const before = databaseFingerprint(db);
    db.prepare('UPDATE _cf_METADATA SET value = value + 1 WHERE key = 2').run();
    db.prepare('UPDATE _cf_METADATA SET value = 999 WHERE key = 2').run();
    assert.equal(databaseFingerprint(db), before);
    db.prepare("UPDATE articles SET title = '更新标题' WHERE id = '1'").run();
    assert.notEqual(databaseFingerprint(db), before);
  } finally {
    db.close();
  }
});

test('unlinkSqlite removes database file together with -wal and -shm sidecars', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'blog-unlink-test-'));
  const dbPath = path.join(dir, 'temp.sqlite');
  try {
    await writeFile(dbPath, 'main');
    await writeFile(`${dbPath}-wal`, 'wal');
    await writeFile(`${dbPath}-shm`, 'shm');
    await unlinkSqlite(dbPath);
    for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
      await assert.rejects(() => readFile(file), { code: 'ENOENT' });
    }
  } finally {
    assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
    await rm(dir, { recursive: true, force: true });
  }
});

test('restoreDatabaseSnapshot reports monotonic progress across all parts', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'blog-progress-test-'));
  const sourcePath = path.join(dir, 'source.sqlite');
  const workDir = path.join(dir, 'work');
  const destPath = path.join(dir, 'restored.sqlite');
  const cloudDb = new DatabaseSync(':memory:');
  const source = new DatabaseSync(sourcePath);
  source.exec(await readFile(new URL('../../src/worker/schema.sql', import.meta.url), 'utf8'));
  source.prepare("INSERT INTO articles (id,title,content,platform,status,createdAt,updatedAt) VALUES ('big','大文章',?,'zhihu','draft',1,1)").run('A'.repeat(420000));
  source.close();
  const fetchImpl = async (_url, options) => {
    const body = JSON.parse(options.body);
    const commands = body.batch ?? [body];
    if (body.batch) cloudDb.exec('BEGIN');
    try {
      const result = commands.map(({ sql, params = [] }) => ({ success: true, results: cloudDb.prepare(sql).all(...params), meta: { size_after: 1000 } }));
      if (body.batch) cloudDb.exec('COMMIT');
      return new Response(JSON.stringify({ success: true, result }), { status: 200 });
    } catch (error) {
      if (body.batch) cloudDb.exec('ROLLBACK');
      throw error;
    }
  };
  const store = new D1BackupStore({ accountId: 'a'.repeat(32), databaseId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', token: 'test-token', fetchImpl });
  try {
    await store.initialize();
    const snapshot = await createDatabaseSnapshot(sourcePath, workDir, { env: { ENCRYPTION_KEY: 'ab'.repeat(32) } });
    assert.equal(snapshot.manifest.parts >= 3, true);
    const version = await store.createVersion({ kind: 'manual', manifest: snapshot.manifest, parts: snapshotParts(snapshot) });
    const progressEvents = [];
    await restoreDatabaseSnapshot(store, version.id, destPath, {
      allowStaged: true,
      onProgress: (completed, total) => progressEvents.push([completed, total]),
    });
    assert.equal(progressEvents.length, snapshot.manifest.parts);
    assert.deepEqual(progressEvents[0], [1, snapshot.manifest.parts]);
    assert.deepEqual(progressEvents.at(-1), [snapshot.manifest.parts, snapshot.manifest.parts]);
    await unlinkSqlite(snapshot.snapshotPath);
    await unlinkSqlite(destPath);
  } finally {
    cloudDb.close();
    assert.equal(path.dirname(dir), path.resolve(os.tmpdir()));
    await rm(dir, { recursive: true, force: true });
  }
});
