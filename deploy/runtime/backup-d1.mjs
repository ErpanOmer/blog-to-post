import { createHash, randomUUID } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';

const ACCOUNT_ID = /^[a-f0-9]{32}$/i;
const DATABASE_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const BACKUP_FORMAT = 'blog-to-post-backup-v2';
export const DAILY_BACKUP_RETENTION_DAYS = 7;
export const DAILY_BACKUP_RETENTION_MS = DAILY_BACKUP_RETENTION_DAYS * 24 * 60 * 60 * 1000;

function encodeChunk(bytes) {
  const compressed = gzipSync(bytes);
  return { id: createHash('sha256').update(compressed).digest('hex'), data: compressed.toString('base64') };
}

function decodeChunk(id, data) {
  if (!/^[a-f0-9]{64}$/.test(id) || typeof data !== 'string') throw new Error('备份分片标识无效');
  const compressed = Buffer.from(data, 'base64');
  if (createHash('sha256').update(compressed).digest('hex') !== id) throw new Error('备份分片校验失败');
  return gunzipSync(compressed);
}

function stringParams(params) {
  return params.map((value) => {
    if (typeof value === 'string') return value;
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    throw new Error('D1 查询参数无效');
  });
}

export class D1BackupStore {
  constructor({ accountId, databaseId, token, fetchImpl = fetch }) {
    if (!ACCOUNT_ID.test(accountId ?? '') || !DATABASE_ID.test(databaseId ?? '') || !token?.trim()) {
      throw new Error('Cloudflare 账号、D1 数据库或 API Token 无效');
    }
    this.url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;
    this.token = token;
    this.fetch = fetchImpl;
    this.sizeBytes = null;
  }

  async request(body) {
    let response;
    try {
      response = await this.fetch(this.url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
      });
    } catch {
      throw new Error('无法连接 Cloudflare D1，请检查网络');
    }
    let payload;
    try { payload = await response.json(); } catch { throw new Error(`Cloudflare D1 返回无效响应（HTTP ${response.status}）`); }
    if (!response.ok || payload.success !== true || !Array.isArray(payload.result) || payload.result.some((item) => item.success !== true)) {
      const code = Number.isInteger(payload.errors?.[0]?.code) ? `，代码 ${payload.errors[0].code}` : '';
      throw new Error(`Cloudflare D1 请求失败（HTTP ${response.status}${code}）`);
    }
    for (const item of payload.result) {
      if (typeof item.meta?.size_after === 'number') this.sizeBytes = item.meta.size_after;
    }
    return payload.result;
  }

  async query(sql, params = []) {
    return (await this.request({ sql, params: stringParams(params) }))[0]?.results ?? [];
  }

  async batch(statements) {
    await this.request({ batch: statements.map(({ sql, params = [] }) => ({ sql, params: stringParams(params) })) });
  }

  async probe() {
    const existing = await this.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB 'btp_backup_*'");
    if (!existing.length) {
      return { initialized: false, versions: [], cloudBytes: this.sizeBytes };
    }
    if (!existing.some((row) => row.name === 'btp_backup_meta')) throw new Error('云端备份表名称已被其他数据使用');
    const marker = await this.query("SELECT value FROM btp_backup_meta WHERE key = 'format'");
    if (marker.length === 1 && marker[0].value === 'blog-to-post-encrypted-backup-v1') {
      throw new Error('云端存在旧版加密备份，请先确认兼容后再恢复');
    }
    if (marker.length !== 1 || marker[0].value !== BACKUP_FORMAT) {
      throw new Error('云端备份表格式不匹配');
    }
    const versions = await this.listVersions();
    return { initialized: true, versions, cloudBytes: this.sizeBytes };
  }

  async initialize() {
    const existing = await this.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB 'btp_backup_*'");
    if (existing.length) {
      if (!existing.some((row) => row.name === 'btp_backup_meta')) throw new Error('云端备份表名称已被其他数据使用');
      const marker = await this.query("SELECT value FROM btp_backup_meta WHERE key = 'format'");
      if (marker.length === 1 && marker[0].value === 'blog-to-post-encrypted-backup-v1') {
        if (!existing.some((row) => row.name === 'btp_backup_versions')) throw new Error('云端备份表格式不完整');
        await this.query("UPDATE btp_backup_meta SET value = ? WHERE key = 'format' AND value = 'blog-to-post-encrypted-backup-v1' AND NOT EXISTS (SELECT 1 FROM btp_backup_versions)", [BACKUP_FORMAT]);
        marker[0].value = (await this.query("SELECT value FROM btp_backup_meta WHERE key = 'format'"))[0]?.value;
        if (marker[0].value !== BACKUP_FORMAT) throw new Error('云端存在旧版加密备份，原备份已保留');
      }
      if (marker.length !== 1 || marker[0].value !== BACKUP_FORMAT) {
        throw new Error('云端备份表格式不匹配');
      }
    }
    await this.batch([
      { sql: 'CREATE TABLE IF NOT EXISTS btp_backup_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)' },
      { sql: "INSERT OR IGNORE INTO btp_backup_meta (key, value) VALUES ('format', 'blog-to-post-backup-v2')" },
      { sql: 'CREATE TABLE IF NOT EXISTS btp_backup_chunks (id TEXT PRIMARY KEY, payload TEXT NOT NULL)' },
      { sql: "CREATE TABLE IF NOT EXISTS btp_backup_versions (id TEXT PRIMARY KEY, kind TEXT NOT NULL, created_at INTEGER NOT NULL, state TEXT NOT NULL, recovery TEXT NOT NULL, manifest TEXT NOT NULL)" },
      { sql: 'CREATE TABLE IF NOT EXISTS btp_backup_refs (version_id TEXT NOT NULL, part_index INTEGER NOT NULL, chunk_id TEXT NOT NULL, PRIMARY KEY (version_id, part_index))' },
      { sql: 'CREATE INDEX IF NOT EXISTS btp_backup_refs_chunk ON btp_backup_refs(chunk_id)' },
      { sql: 'CREATE TABLE IF NOT EXISTS btp_backup_head (name TEXT PRIMARY KEY, version_id TEXT NOT NULL)' },
    ]);
  }

  async createVersion({ kind, manifest, parts, capturedAt = Date.now(), onProgress = () => {} }) {
    if (!['realtime', 'daily', 'manual'].includes(kind)) throw new Error('备份类型无效');
    if (!Number.isSafeInteger(manifest?.parts) || manifest.parts < 1) throw new Error('备份清单无效');
    const id = randomUUID();
    const createdAt = capturedAt;
    if (!Number.isSafeInteger(createdAt) || createdAt < 0) throw new Error('备份时间无效');
    await this.query(
      'INSERT INTO btp_backup_versions (id, kind, created_at, state, recovery, manifest) VALUES (?, ?, ?, ?, ?, ?)',
      [id, kind, createdAt, 'uploading', '{}', JSON.stringify(manifest)],
    );
    let partIndex = 0;
    for await (const part of parts) {
      if (this.sizeBytes !== null && this.sizeBytes >= 450000000) {
        throw new Error('云端 D1 空间不足，已保留最后一个成功的备份');
      }
      const bytes = Buffer.from(part);
      const chunk = encodeChunk(bytes);
      await this.batch([
        { sql: 'INSERT OR IGNORE INTO btp_backup_chunks (id, payload) VALUES (?, ?)', params: [chunk.id, chunk.data] },
        { sql: 'INSERT INTO btp_backup_refs (version_id, part_index, chunk_id) VALUES (?, ?, ?)', params: [id, partIndex, chunk.id] },
      ]);
      partIndex++;
      onProgress(partIndex);
    }
    if (partIndex !== manifest.parts) throw new Error('备份分片数量不匹配');
    await this.query("UPDATE btp_backup_versions SET state = 'staged' WHERE id = ? AND state = 'uploading'", [id]);
    return { id, kind, createdAt, parts: partIndex };
  }

  async commitVersion(id) {
    await this.batch([
      { sql: "UPDATE btp_backup_versions SET state = 'complete' WHERE id = ? AND state = 'staged'", params: [id] },
      { sql: "INSERT INTO btp_backup_head (name, version_id) SELECT 'latest', id FROM btp_backup_versions WHERE id = ? AND state = 'complete' ON CONFLICT(name) DO UPDATE SET version_id = excluded.version_id WHERE (SELECT created_at FROM btp_backup_versions WHERE id = excluded.version_id) >= (SELECT created_at FROM btp_backup_versions WHERE id = btp_backup_head.version_id)", params: [id] },
    ]);
    const version = await this.query("SELECT state FROM btp_backup_versions WHERE id = ?", [id]);
    const head = await this.query("SELECT version_id FROM btp_backup_head WHERE name = 'latest'");
    if (version.length !== 1 || version[0].state !== 'complete' || head.length !== 1) throw new Error('无法确认云端备份版本');
  }

  async listVersions() {
    const rows = await this.query(
      "SELECT id, kind, created_at, manifest FROM btp_backup_versions WHERE state = 'complete' ORDER BY created_at DESC",
    );
    return rows.map((row) => {
      let manifest = null;
      try { manifest = row.manifest ? JSON.parse(row.manifest) : null; } catch {}
      return {
        id: row.id,
        kind: row.kind,
        createdAt: Number(row.created_at),
        parts: typeof manifest?.parts === 'number' ? manifest.parts : undefined,
        sqliteBytes: typeof manifest?.sqliteBytes === 'number' ? manifest.sqliteBytes : null,
        scopes: manifest?.scopes ?? null,
        summary: manifest?.summary ?? null,
      };
    });
  }

  async deleteVersion(id) {
    if (!id || typeof id !== 'string') throw new Error('备份版本标识无效');
    const existing = await this.query('SELECT id FROM btp_backup_versions WHERE id = ?', [id]);
    if (!existing.length) throw new Error('备份版本不存在');
    await this.batch([
      { sql: 'DELETE FROM btp_backup_head WHERE version_id = ?', params: [id] },
      { sql: 'DELETE FROM btp_backup_refs WHERE version_id = ?', params: [id] },
      { sql: 'DELETE FROM btp_backup_versions WHERE id = ?', params: [id] },
      { sql: "INSERT OR IGNORE INTO btp_backup_head (name, version_id) SELECT 'latest', id FROM btp_backup_versions WHERE state = 'complete' ORDER BY created_at DESC LIMIT 1" },
      { sql: 'DELETE FROM btp_backup_chunks WHERE NOT EXISTS (SELECT 1 FROM btp_backup_refs WHERE chunk_id = btp_backup_chunks.id)' },
    ]);
  }

  async clearAll() {
    await this.batch([
      { sql: 'DELETE FROM btp_backup_head' },
      { sql: 'DELETE FROM btp_backup_refs' },
      { sql: 'DELETE FROM btp_backup_versions' },
      { sql: 'DELETE FROM btp_backup_chunks' },
    ]);
  }

  async latestVersionId() {
    const rows = await this.query("SELECT version_id FROM btp_backup_head WHERE name = 'latest'");
    return rows[0]?.version_id ?? null;
  }

  async getVersion(id, { allowStaged = false } = {}) {
    const marker = await this.query("SELECT value FROM btp_backup_meta WHERE key = 'format'");
    if (marker.length !== 1 || marker[0].value !== BACKUP_FORMAT) throw new Error('云端备份表格式不匹配');
    const rows = await this.query(
      `SELECT id, kind, created_at, manifest FROM btp_backup_versions WHERE id = ? AND state IN (${allowStaged ? "'complete', 'staged'" : "'complete'"})`,
      [id],
    );
    if (rows.length !== 1) throw new Error('备份版本不存在或尚未完成');
    const row = rows[0];
    return { id: row.id, kind: row.kind, createdAt: Number(row.created_at), manifest: JSON.parse(row.manifest) };
  }

  async *readVersion(id, options = {}) {
    const version = await this.getVersion(id, options);
    if (!Number.isSafeInteger(version.manifest?.parts) || version.manifest.parts < 1 || version.manifest.parts > 1000000) {
      throw new Error('备份清单无效');
    }
    let offset = 0;
    while (offset < version.manifest.parts) {
      const rows = await this.query(
        'SELECT r.part_index, r.chunk_id, c.payload FROM btp_backup_refs r LEFT JOIN btp_backup_chunks c ON c.id = r.chunk_id WHERE r.version_id = ? AND r.part_index >= ? ORDER BY r.part_index LIMIT 4',
        [id, offset],
      );
      if (!rows.length) throw new Error('备份分片缺失');
      for (const row of rows) {
        if (Number(row.part_index) !== offset) throw new Error('备份分片顺序无效');
        if (typeof row.payload !== 'string') throw new Error('备份分片缺失');
        yield decodeChunk(row.chunk_id, row.payload);
        offset++;
      }
    }
  }

  async prune(now = Date.now()) {
    const cutoff = now - DAILY_BACKUP_RETENTION_MS;
    const stale = "id NOT IN (SELECT version_id FROM btp_backup_head) AND ((state IN ('uploading', 'staged') AND created_at < ?) OR (state = 'complete' AND (kind = 'realtime' OR created_at < ?)))";
    await this.batch([
      { sql: `DELETE FROM btp_backup_refs WHERE version_id IN (SELECT id FROM btp_backup_versions WHERE ${stale})`, params: [now - 24 * 60 * 60 * 1000, cutoff] },
      { sql: `DELETE FROM btp_backup_versions WHERE ${stale}`, params: [now - 24 * 60 * 60 * 1000, cutoff] },
      { sql: 'DELETE FROM btp_backup_chunks WHERE NOT EXISTS (SELECT 1 FROM btp_backup_refs WHERE chunk_id = btp_backup_chunks.id)' },
    ]);
  }
}
