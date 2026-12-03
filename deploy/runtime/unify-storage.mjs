import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdir, readdir, stat } from 'node:fs/promises';
import { createReadStream, globSync } from 'node:fs';
import { DatabaseSync, backup } from 'node:sqlite';
import path from 'node:path';
import { dataDir, workerConfig } from './config.mjs';

const CHUNK_SIZE = 192 * 1024;
const MIGRATION_NAME = 'legacy-kv-r2-to-d1-v1';

async function copyStore(source, destination) {
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(destination, entry.name);
    if (entry.isDirectory()) await copyStore(from, to);
    else if (entry.name.endsWith('.sqlite')) {
      const sourceDb = new DatabaseSync(from, { readOnly: true });
      try { await backup(sourceDb, to); } finally { sourceDb.close(); }
    } else if (!entry.name.endsWith('-wal') && !entry.name.endsWith('-shm')) {
      await cp(from, to);
    }
  }
}

async function checkpoint() {
  const destination = path.join(dataDir, 'migration-backups', String(Date.now()));
  for (const store of ['d1', 'kv', 'r2']) {
    try { await copyStore(path.join(dataDir, store), path.join(destination, store)); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return destination;
}

async function insertEntry(db, kind, key, files, expectedSize, expiration, metadata) {
  if (!Number.isSafeInteger(expectedSize) || expectedSize < 0) throw new Error('Legacy storage size is invalid');
  const revision = randomUUID();
  db.prepare('INSERT INTO app_storage_entries (kind, key, expiration, metadata, size, revision) VALUES (?, ?, ?, ?, ?, ?)')
    .run(kind, key, expiration ?? null, metadata === undefined ? null : JSON.stringify(metadata), expectedSize, revision);
  const insert = db.prepare('INSERT INTO app_storage_chunks (kind, key, revision, chunk_index, data) VALUES (?, ?, ?, ?, ?)');
  const sourceHash = createHash('sha256');
  let total = 0;
  let chunkIndex = 0;
  let remainder = Buffer.alloc(0);
  for (const file of files) {
    for await (const chunk of createReadStream(file, { highWaterMark: CHUNK_SIZE })) {
      sourceHash.update(chunk);
      total += chunk.length;
      let pending = remainder.length ? Buffer.concat([remainder, chunk]) : chunk;
      while (pending.length >= CHUNK_SIZE) {
        insert.run(kind, key, revision, chunkIndex++, pending.subarray(0, CHUNK_SIZE).toString('base64'));
        pending = pending.subarray(CHUNK_SIZE);
      }
      remainder = Buffer.from(pending);
    }
  }
  if (remainder.length) insert.run(kind, key, revision, chunkIndex, remainder.toString('base64'));
  const restoredHash = createHash('sha256');
  let restoredSize = 0;
  for (const row of db.prepare('SELECT data FROM app_storage_chunks WHERE kind = ? AND key = ? AND revision = ? ORDER BY chunk_index').iterate(kind, key, revision)) {
    const chunk = Buffer.from(row.data, 'base64');
    restoredHash.update(chunk);
    restoredSize += chunk.length;
  }
  if (total !== expectedSize || restoredSize !== expectedSize || restoredHash.digest('hex') !== sourceHash.digest('hex')) {
    throw new Error('Legacy storage verification failed');
  }
}

// This runs only while the application listener and scheduler are stopped.
export async function unifyLegacyStorage(dbPath, { stageOnly = false } = {}) {
  let db = new DatabaseSync(dbPath);
  try {
    if (db.prepare('SELECT 1 FROM app_storage_migrations WHERE name = ?').get(MIGRATION_NAME)) {
      return { alreadyMigrated: true };
    }
    db.close();
    db = undefined;
    const snapshot = await checkpoint();
    const counts = { kv: 0, r2: 0 };
    const kvId = workerConfig.kv_namespaces.find((binding) => binding.binding === 'PROMPTS')?.id;
    const bucketName = workerConfig.r2_buckets.find((binding) => binding.binding === 'DRAFTS')?.bucket_name;
    if (!kvId || !bucketName) throw new Error('Legacy storage bindings are missing');
    const kvFiles = globSync(path.join(snapshot, 'kv', 'miniflare-KVNamespaceObject', '*.sqlite').replaceAll('\\', '/'));
    const r2Files = globSync(path.join(snapshot, 'r2', 'miniflare-R2BucketObject', '*.sqlite').replaceAll('\\', '/'));
    if (kvFiles.length > 1 || r2Files.length > 1) throw new Error('Ambiguous legacy storage databases');
    const snapshotDbFiles = globSync(path.join(snapshot, 'd1', '**', '*.sqlite').replaceAll('\\', '/'))
      .filter((file) => path.basename(file) !== 'metadata.sqlite');
    if (snapshotDbFiles.length !== 1) throw new Error('Migration snapshot database is missing or ambiguous');
    let targetDbPath = dbPath;
    if (stageOnly) {
      const stagingDir = path.join(dataDir, 'migration-staging');
      await mkdir(stagingDir, { recursive: true, mode: 0o700 });
      targetDbPath = path.join(stagingDir, `${randomUUID()}.sqlite`);
      const source = new DatabaseSync(snapshotDbFiles[0], { readOnly: true });
      try { await backup(source, targetDbPath); } finally { source.close(); }
    }
    db = new DatabaseSync(targetDbPath);
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 10000; BEGIN IMMEDIATE');
    try {
      if (kvFiles.length) {
        const legacy = new DatabaseSync(kvFiles[0], { readOnly: true });
        try {
          for (const entry of legacy.prepare('SELECT key, blob_id, expiration, metadata FROM _mf_entries').iterate()) {
            if (!/^[a-f0-9]+$/i.test(entry.blob_id)) throw new Error('Invalid legacy KV blob identifier');
            const file = path.join(snapshot, 'kv', kvId, 'blobs', entry.blob_id);
            const size = (await stat(file)).size;
            const expiration = entry.expiration === null ? null : Math.floor(entry.expiration / 1000);
            await insertEntry(db, 'kv', entry.key, [file], size, expiration, entry.metadata === null ? undefined : JSON.parse(entry.metadata));
            counts.kv++;
          }
        } finally { legacy.close(); }
      }
      if (r2Files.length) {
        const legacy = new DatabaseSync(r2Files[0], { readOnly: true });
        try {
          if (legacy.prepare('SELECT count(*) AS n FROM _mf_multipart_uploads WHERE state = 0').get().n) {
            throw new Error('Legacy multipart uploads must finish before migration');
          }
          for (const entry of legacy.prepare('SELECT * FROM _mf_objects').iterate()) {
            const parts = entry.blob_id === null
              ? legacy.prepare('SELECT blob_id, size FROM _mf_multipart_parts WHERE object_key = ? ORDER BY part_number').all(entry.key)
              : [{ blob_id: entry.blob_id, size: entry.size }];
            if (!parts.length) throw new Error('Legacy R2 object has no data');
            const files = [];
            for (const part of parts) {
              if (!/^[a-f0-9]+$/i.test(part.blob_id ?? '')) throw new Error('Invalid legacy R2 blob identifier');
              const file = path.join(snapshot, 'r2', bucketName, 'blobs', part.blob_id);
              if ((await stat(file)).size !== part.size) throw new Error('Legacy R2 part size mismatch');
              files.push(file);
            }
            await insertEntry(db, 'r2', entry.key, files, entry.size, null, {
              httpMetadata: JSON.parse(entry.http_metadata),
              customMetadata: JSON.parse(entry.custom_metadata),
              uploaded: entry.uploaded,
              checksums: JSON.parse(entry.checksums),
              etag: entry.etag,
              version: entry.version,
            });
            counts.r2++;
          }
        } finally { legacy.close(); }
      }
      db.prepare('INSERT INTO app_storage_migrations (name, completed_at, details) VALUES (?, ?, ?)')
        .run(MIGRATION_NAME, Date.now(), JSON.stringify(counts));
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return { alreadyMigrated: false, counts, snapshot, dbPath: targetDbPath };
  } finally {
    if (db) db.close();
  }
}
