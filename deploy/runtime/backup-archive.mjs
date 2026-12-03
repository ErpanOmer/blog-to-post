import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, stat, unlink } from 'node:fs/promises';
import { DatabaseSync, backup } from 'node:sqlite';
import path from 'node:path';
import {
  appStorageWhereClause,
  inspectDatabaseSummary,
  isTableIncludedInScopes,
  normalizeScopes,
  pruneSnapshotForScopes,
} from './backup-scopes.mjs';

const PART_SIZE = 192 * 1024;
const REQUIRED_TABLES = ['articles', 'platform_accounts', 'article_publications', 'app_storage_entries', 'app_storage_chunks'];

async function sha256File(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

export async function unlinkSqlite(filePath) {
  if (!filePath) return;
  await Promise.all([
    unlink(filePath).catch(() => {}),
    unlink(`${filePath}-wal`).catch(() => {}),
    unlink(`${filePath}-shm`).catch(() => {}),
  ]);
}

export function databaseFingerprint(db, rawScopes) {
  const scopes = normalizeScopes(rawScopes);
  const hash = createHash('sha256');
  hash.update(`SCOPES:${JSON.stringify(scopes)}\0`);
  db.exec('BEGIN');
  try {
    const defs = db.prepare(
      "SELECT type, name, sql FROM sqlite_master WHERE name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' ORDER BY type, name",
    ).all();
    hash.update(JSON.stringify(defs));
    for (const def of defs) {
      if (def.type !== 'table') continue;
      if (!isTableIncludedInScopes(def.name, scopes)) continue;
      const quoted = `"${def.name.replaceAll('"', '""')}"`;
      hash.update(`\0T:${def.name}\0`);
      const info = db.prepare(`PRAGMA table_info(${quoted})`).all();
      const primary = info
        .filter((column) => column.pk)
        .sort((a, b) => a.pk - b.pk)
        .map((column) => `"${column.name.replaceAll('"', '""')}"`);
      const orderBy = primary.length ? primary.join(', ') : 'rowid';
      const where = (def.name === 'app_storage_entries' || def.name === 'app_storage_chunks')
        ? ` WHERE ${appStorageWhereClause(scopes)}`
        : '';
      const stmt = db.prepare(`SELECT * FROM ${quoted}${where} ORDER BY ${orderBy}`);
      stmt.setReadBigInts(true);
      for (const row of stmt.iterate()) {
        for (const value of Object.values(row)) {
          if (value === null) {
            hash.update('\x01');
          } else if (typeof value === 'string') {
            const buf = Buffer.from(value, 'utf8');
            hash.update(`\x02${buf.length}:`);
            hash.update(buf);
          } else if (value instanceof Uint8Array) {
            hash.update(`\x03${value.length}:`);
            hash.update(value);
          } else {
            const text = String(value);
            hash.update(`\x04${text.length}:${text}`);
          }
        }
        hash.update('\x05');
      }
    }
  } finally {
    try { db.exec('ROLLBACK'); } catch {}
  }
  return hash.digest('hex');
}

export async function createDatabaseSnapshot(dbPath, workDir, runtime, rawScopes) {
  const scopes = normalizeScopes(rawScopes);
  await mkdir(workDir, { recursive: true, mode: 0o700 });
  const snapshotPath = path.join(workDir, `${randomUUID()}.sqlite`);
  const source = new DatabaseSync(dbPath, { readOnly: true });
  try { await backup(source, snapshotPath); } finally { source.close(); }
  try {
    pruneSnapshotForScopes(snapshotPath, scopes);
    const size = (await stat(snapshotPath)).size;
    let fingerprint;
    let summary;
    const check = new DatabaseSync(snapshotPath, { readOnly: true });
    try {
      if (check.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('数据库快照完整性检查失败');
      for (const name of REQUIRED_TABLES) {
        if (!check.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)) {
          throw new Error('数据库快照缺少必要的数据表');
        }
      }
      fingerprint = databaseFingerprint(check, scopes);
      summary = inspectDatabaseSummary(check, scopes, size);
    } finally { check.close(); }
    const header = Buffer.from(JSON.stringify({
      format: 1,
      sqliteBytes: size,
      sha256: await sha256File(snapshotPath),
      runtime,
      scopes,
      summary,
    }), 'utf8');
    if (header.length > PART_SIZE) throw new Error('恢复配置过大');
    return {
      snapshotPath,
      header,
      manifest: { format: 1, parts: 1 + Math.ceil(size / PART_SIZE), sqliteBytes: size, scopes, summary },
      fingerprint,
      summary,
    };
  } catch (error) {
    await unlinkSqlite(snapshotPath);
    throw error;
  }
}

export async function* snapshotParts(snapshot) {
  yield snapshot.header;
  const file = await open(snapshot.snapshotPath, 'r');
  try {
    let position = 0;
    for (;;) {
      const bytes = Buffer.allocUnsafe(PART_SIZE);
      const { bytesRead } = await file.read(bytes, 0, PART_SIZE, position);
      if (!bytesRead) break;
      yield bytes.subarray(0, bytesRead);
      position += bytesRead;
    }
  } finally { await file.close(); }
}

export async function restoreDatabaseSnapshot(store, versionId, destination, options = {}) {
  const { onProgress } = options;
  const version = await store.getVersion(versionId, options);
  if (version.manifest?.format !== 1) throw new Error('不支持的备份格式');
  const parts = store.readVersion(versionId, options);
  const first = await parts.next();
  if (first.done || first.value.length > PART_SIZE) throw new Error('备份恢复配置无效');
  let header;
  try { header = JSON.parse(first.value.toString('utf8')); } catch { throw new Error('备份恢复配置无效'); }
  if (header.format !== 1 || !Number.isSafeInteger(header.sqliteBytes) || header.sqliteBytes < 1 ||
      !/^[a-f0-9]{64}$/.test(header.sha256 ?? '') || typeof header.runtime !== 'object' || header.runtime === null ||
      version.manifest.parts !== 1 + Math.ceil(header.sqliteBytes / PART_SIZE)) {
    throw new Error('备份恢复配置无效');
  }
  let completed = 1;
  onProgress?.(completed, version.manifest.parts);
  const file = await open(destination, 'wx', 0o600);
  const hash = createHash('sha256');
  let size = 0;
  try {
    for await (const bytes of parts) {
      if (bytes.length > PART_SIZE || size + bytes.length > header.sqliteBytes) throw new Error('数据库备份大小无效');
      await file.writeFile(bytes);
      hash.update(bytes);
      size += bytes.length;
      completed++;
      onProgress?.(completed, version.manifest.parts);
    }
  } catch (error) {
    await file.close();
    await unlinkSqlite(destination);
    throw error;
  }
  await file.close();
  try {
    if (size !== header.sqliteBytes || hash.digest('hex') !== header.sha256) throw new Error('数据库备份校验失败');
    const check = new DatabaseSync(destination, { readOnly: true });
    try {
      if (check.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('恢复数据库完整性检查失败');
      for (const name of REQUIRED_TABLES) {
        if (!check.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)) {
          throw new Error('恢复数据库缺少必要的数据表');
        }
      }
    } finally { check.close(); }
    return { version, runtime: header.runtime };
  } catch (error) {
    await unlinkSqlite(destination);
    throw error;
  }
}
