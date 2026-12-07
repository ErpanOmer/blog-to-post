import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, cpSync, writeFileSync, readFileSync, globSync, chmodSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Miniflare } from 'miniflare';
import { runtimeOptions } from '../runtime/config.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const fixture = path.join(root, 'deployment-artifacts', `integration-${Date.now()}`);
mkdirSync(fixture, { recursive: true });
for (const file of ['deploy/runtime', 'migrations', 'src/worker/schema.sql', 'dist/client', 'dist/blog_to_post/index.js', 'dist/blog_to_post/wrangler.json']) {
  const dest = path.join(fixture, file);
  mkdirSync(path.dirname(dest), { recursive: true });
  cpSync(path.join(root, file), dest, { recursive: true });
}
const data = path.join(fixture, 'data');
const port = 18476;
const base = `http://127.0.0.1:${port}`;
let child;
let output = '';
const env = { ...process.env, ENCRYPTION_KEY: 'ab'.repeat(32), ENVIRONMENT: 'production', DATA_DIR: data, PORT: String(port), HOST: '127.0.0.1', DISABLE_SCHEDULED: 'true' };
function launch() {
  output = '';
  child = spawn(process.execPath, ['deploy/runtime/server.mjs'], { cwd: fixture, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  child.stdout.on('data', d => { output += d; });
  child.stderr.on('data', d => { output += d; });
  return child;
}
async function start() {
  launch();
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error(output);
    if (output.includes('Blog-to-Post ready')) return;
    await delay(100);
  }
  throw new Error('Server did not start: ' + output);
}
async function stop() {
  if (!child || child.exitCode !== null) return;
  // A normal signal reaches the supervisor on POSIX. Windows cannot deliver SIGTERM,
  // so stop the fixture's full process tree there, then verify WAL recovery on restart.
  const exited = new Promise(resolve => child.once('exit', resolve));
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
  else child.kill('SIGTERM');
  await exited;
}
async function json(url, method = 'GET', body) {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  assert.equal(r.status, 200, `${method} ${url}`);
  return r.json();
}

test('D1 + KV + R2 survive restart; failed migration rolls back', { timeout: 90000 }, async t => {
  t.after(stop);
  await start();
  assert.equal((await json('/api/articles')).length, 0);
  assert.equal((await json('/api/backup/status')).configured, false);
  const rejectedBackupRequest = await fetch(base + '/api/backup/configure', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://untrusted.example' }, body: '{}',
  });
  assert.equal(rejectedBackupRequest.status, 403);
  const a = await json('/api/articles', 'POST', { title: '持久化验证', content: '# Unicode ✓', tags: ['测试'] });
  await json(`/api/articles/${a.id}`, 'PUT', { content: '# Unicode ✓\nUpdated' });
  await json('/api/settings/platform-publish/zhihu', 'PUT', { footerSlot: 'Persistent footer ✓' });
  assert.equal((await fetch(base + '/__scheduled')).status, 404);
  assert.equal((await fetch(base + '/api/missing')).status, 404);
  assert.match(await (await fetch(base + '/deep/link')).text(), /<div id="root">/);
  await stop();
  await start();
  assert.equal((await json(`/api/articles/${a.id}`)).content, '# Unicode ✓\nUpdated');
  assert.equal((await json('/api/articles')).length, 1);
  await stop();

  const options = runtimeOptions();
  const mf = new Miniflare({ ...options, d1Persist: path.join(data, 'd1'), kvPersist: path.join(data, 'kv'), r2Persist: path.join(data, 'r2'), cachePersist: path.join(data, 'cache') });
  const expiresAt = Math.floor(Date.now() / 1000) + 3600;
  const largeObject = new Uint8Array(300000).fill(0x5a);
  try {
    const kv = await mf.getKVNamespace('PROMPTS');
    const bucket = await mf.getR2Bucket('DRAFTS');
    assert.equal(JSON.parse(await kv.get('settings:platform-publish')).zhihu.footerSlot, 'Persistent footer ✓');
    await kv.put('test:expiry', 'expires', { expiration: expiresAt, metadata: { label: 'test' } });
    await bucket.put('large.bin', largeObject, { httpMetadata: { contentType: 'application/octet-stream' }, customMetadata: { label: 'test' } });
    const multipart = await bucket.createMultipartUpload('multipart.bin');
    const part = await multipart.uploadPart(1, new Uint8Array([1, 2, 3]));
    await multipart.complete([part]);
    const object = await bucket.get(`drafts/${a.id}.md`);
    assert.equal(await object.text(), '# Unicode ✓\nUpdated');
  } finally { await mf.dispose(); }

  const unifiedDbFile = globSync(path.join(data, 'd1/**/*.sqlite').replaceAll('\\', '/')).find(f => path.basename(f) !== 'metadata.sqlite');
  const migration = spawn(process.execPath, ['--input-type=module', '-e',
    `import { unifyLegacyStorage } from './deploy/runtime/unify-storage.mjs'; const result = await unifyLegacyStorage(process.argv[1]); if (result.counts.kv !== 2 || result.counts.r2 !== 3) process.exit(2);`,
    unifiedDbFile], { cwd: fixture, env, windowsHide: true });
  let migrationOutput = '';
  migration.stderr.on('data', chunk => { migrationOutput += chunk; });
  const migrationTimeout = setTimeout(() => migration.kill(), 15000);
  const migrationCode = await new Promise(resolve => migration.once('exit', resolve));
  clearTimeout(migrationTimeout);
  assert.equal(migrationCode, 0, migrationOutput);
  // Seed an 8-day-old publish task + step, a recent 1-day-old task + step, and an orphan step
  // while the server is stopped, then verify startup + /api/publish/tasks purges expired/orphan rows.
  {
    const seedDb = new DatabaseSync(unifiedDbFile);
    const now = Date.now();
    const eightDaysAgo = now - 8 * 24 * 60 * 60 * 1000;
    const oneDayAgo = now - 24 * 60 * 60 * 1000;
    try {
      seedDb.exec('PRAGMA foreign_keys = OFF;');
      seedDb.prepare(
        "INSERT INTO publish_tasks (id,type,status,articleIds,accountConfigs,totalSteps,createdAt,updatedAt) VALUES ('old-task','single','completed','[]','[]',1,?,?)",
      ).run(eightDaysAgo, eightDaysAgo);
      seedDb.prepare(
        "INSERT INTO publish_task_steps (id,taskId,stepNumber,platform,stepType,status,createdAt) VALUES ('old-step','old-task',1,'zhihu','publish_article','completed',?)",
      ).run(eightDaysAgo);
      seedDb.prepare(
        "INSERT INTO publish_tasks (id,type,status,articleIds,accountConfigs,totalSteps,createdAt,updatedAt) VALUES ('fresh-task','single','completed','[]','[]',1,?,?)",
      ).run(oneDayAgo, oneDayAgo);
      seedDb.prepare(
        "INSERT INTO publish_task_steps (id,taskId,stepNumber,platform,stepType,status,createdAt) VALUES ('fresh-step','fresh-task',1,'zhihu','publish_article','completed',?)",
      ).run(oneDayAgo);
      seedDb.prepare(
        "INSERT INTO publish_task_steps (id,taskId,stepNumber,platform,stepType,status,createdAt) VALUES ('orphan-step','missing-task',1,'zhihu','publish_article','completed',?)",
      ).run(oneDayAgo);
      seedDb.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
    } finally { seedDb.close(); }
  }
  await start();
  assert.equal((await json('/api/settings/platform-publish')).zhihu.footerSlot, 'Persistent footer ✓');
  // Removed prompt edit endpoint must return 404.
  assert.equal((await fetch(base + '/api/ai/prompts')).status, 404);
  const recentTasks = await json('/api/publish/tasks');
  assert.deepEqual(recentTasks.map((t) => t.id), ['fresh-task']);
  const migratedContent = `${'x'.repeat(220000)}✓`;
  await json(`/api/articles/${a.id}`, 'PUT', { content: migratedContent });
  assert.equal((await json(`/api/articles/${a.id}`)).content, migratedContent);
  await stop();
  const unified = new DatabaseSync(unifiedDbFile, { readOnly: true });
  try {
    assert.equal(unified.prepare("SELECT count(*) AS n FROM publish_tasks").get().n, 1);
    assert.equal(unified.prepare("SELECT count(*) AS n FROM publish_task_steps").get().n, 1);
    assert.equal(unified.prepare("SELECT id FROM publish_task_steps").get().id, 'fresh-step');
    assert.equal(unified.prepare("SELECT count(*) AS n FROM app_storage_entries WHERE kind = 'kv'").get().n, 2);
    assert.equal(unified.prepare("SELECT count(*) AS n FROM app_storage_entries WHERE kind = 'r2'").get().n, 3);
    assert.equal(unified.prepare('SELECT count(*) AS n FROM app_storage_migrations').get().n, 1);
    const expiry = unified.prepare("SELECT expiration, metadata FROM app_storage_entries WHERE kind = 'kv' AND key = 'test:expiry'").get();
    assert.equal(expiry.expiration, expiresAt);
    assert.equal(JSON.parse(expiry.metadata).label, 'test');
    const object = unified.prepare("SELECT size, metadata FROM app_storage_entries WHERE kind = 'r2' AND key = 'large.bin'").get();
    assert.equal(object.size, largeObject.length);
    assert.equal(JSON.parse(object.metadata).customMetadata.label, 'test');
    const chunks = unified.prepare("SELECT data FROM app_storage_chunks WHERE kind = 'r2' AND key = 'large.bin' ORDER BY chunk_index").all();
    assert.deepEqual(Buffer.concat(chunks.map(chunk => Buffer.from(chunk.data, 'base64'))), Buffer.from(largeObject));
    const multipartChunk = unified.prepare("SELECT data FROM app_storage_chunks WHERE kind = 'r2' AND key = 'multipart.bin'").get();
    assert.deepEqual(Buffer.from(multipartChunk.data, 'base64'), Buffer.from([1, 2, 3]));
    const draftChunks = unified.prepare("SELECT data FROM app_storage_chunks WHERE kind = 'r2' AND key = ? ORDER BY chunk_index").all(`drafts/${a.id}.md`);
    assert.equal(draftChunks.length, 2);
    assert.equal(Buffer.concat(draftChunks.map(chunk => Buffer.from(chunk.data, 'base64'))).toString('utf8'), migratedContent);
  } finally { unified.close(); }

  writeFileSync(path.join(fixture, 'migrations/0099_deliberate_failure.sql'), 'ALTER TABLE articles ADD COLUMN rollback_probe TEXT; SELECT * FROM nonexistent_probe_table;');
  launch();
  const code = await new Promise(resolve => child.once('exit', resolve));
  assert.notEqual(code, 0);
  assert.match(output, /nonexistent_probe_table/);
  const dbFile = globSync(path.join(data, 'd1/**/*.sqlite').replaceAll('\\', '/')).find(f => path.basename(f) !== 'metadata.sqlite');
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA table_info(articles)').all().some(c => c.name === 'rollback_probe'), false);
    assert.equal(db.prepare('SELECT count(*) n FROM articles').get().n, 1);
    assert.equal(db.prepare('SELECT count(*) n FROM d1_migrations').get().n, 15);
    const indexNames = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((row) => row.name));
    for (const expectedIndex of [
      'idx_articles_createdAt',
      'idx_article_publications_updatedAt_createdAt',
      'idx_publish_tasks_createdAt',
      'idx_publish_task_steps_taskId_stepNumber',
    ]) {
      assert.equal(indexNames.has(expectedIndex), true, `Missing index ${expectedIndex}`);
    }
    const articlesPlan = db.prepare('EXPLAIN QUERY PLAN SELECT id FROM articles ORDER BY createdAt DESC').all().map((r) => r.detail).join(' | ');
    assert.equal(articlesPlan.includes('TEMP B-TREE'), false, `Unexpected temp B-tree for articles: ${articlesPlan}`);
    const publicationsPlan = db.prepare('EXPLAIN QUERY PLAN SELECT id FROM article_publications ORDER BY updatedAt DESC, createdAt DESC').all().map((r) => r.detail).join(' | ');
    assert.equal(publicationsPlan.includes('TEMP B-TREE'), false, `Unexpected temp B-tree for article_publications: ${publicationsPlan}`);
  } finally { db.close(); }
});

test('actual Git commit invokes the opt-in post-commit hook', () => {
  const dir = path.join(fixture, 'hook-repo');
  mkdirSync(path.join(dir, '.githooks'), { recursive: true });
  mkdirSync(path.join(dir, 'deploy'), { recursive: true });
  cpSync(path.join(root, '.githooks/post-commit'), path.join(dir, '.githooks/post-commit'));
  chmodSync(path.join(dir, '.githooks/post-commit'), 0o755);
  writeFileSync(path.join(dir, 'deploy/deploy.mjs'), "import{writeFileSync}from'node:fs';import{execFileSync}from'node:child_process';writeFileSync('hook-ran',execFileSync('git',['rev-parse','HEAD']));");
  function git(...args) {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  }
  git('init');
  git('config', 'core.hooksPath', '.githooks');
  git('config', 'blog-to-post.autoDeploy', 'true');
  git('add', '.');
  git('-c', 'user.name=Deployment Test', '-c', 'user.email=deployment-test@localhost', 'commit', '-m', 'Verify deployment hook');
  assert.equal(readFileSync(path.join(dir, 'hook-ran'), 'utf8').trim(), git('rev-parse', 'HEAD'));
});
