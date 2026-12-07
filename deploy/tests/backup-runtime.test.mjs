import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, globSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = path.resolve(import.meta.dirname, '../..');

test('configured backup migrates legacy stores, synchronizes changes and restores a version', { timeout: 180000 }, async (t) => {
  const fixture = path.join(root, 'deployment-artifacts', `backup-integration-${Date.now()}`);
  mkdirSync(fixture, { recursive: true });
  for (const file of ['deploy/runtime', 'migrations', 'src/worker/schema.sql', 'dist/client', 'dist/blog_to_post/index.js', 'dist/blog_to_post/wrangler.json']) {
    const destination = path.join(fixture, file);
    mkdirSync(path.dirname(destination), { recursive: true });
    cpSync(path.join(root, file), destination, { recursive: true });
  }
  const cloud = new DatabaseSync(':memory:');
  let cloudDelayMs = 0;
  const cloudServer = createServer(async (request, response) => {
    try {
      if (cloudDelayMs > 0) await delay(cloudDelayMs);
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const commands = body.batch ?? [body];
      if (body.batch) cloud.exec('BEGIN');
      try {
        const result = commands.map(({ sql, params = [] }) => ({ success: true, results: cloud.prepare(sql).all(...params), meta: { size_after: 1000 } }));
        if (body.batch) cloud.exec('COMMIT');
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ success: true, result }));
      } catch (error) {
        if (body.batch) cloud.exec('ROLLBACK');
        throw error;
      }
    } catch {
      response.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ success: false, errors: [{ code: 1000 }] }));
    }
  });
  await new Promise(resolve => cloudServer.listen(0, '127.0.0.1', resolve));
  const cloudPort = cloudServer.address().port;
  const preload = path.join(fixture, 'mock-cloud.mjs');
  writeFileSync(preload, `const original = globalThis.fetch; globalThis.fetch = (input, options) => String(input).startsWith('https://api.cloudflare.com/client/v4/accounts/') ? original('http://127.0.0.1:${cloudPort}/query', options) : original(input, options);`);
  const port = 18477;
  const base = `http://127.0.0.1:${port}`;
  const env = { ...process.env, ENCRYPTION_KEY: 'ab'.repeat(32), ENVIRONMENT: 'production', DATA_DIR: path.join(fixture, 'data'), PORT: String(port), HOST: '127.0.0.1', DISABLE_SCHEDULED: 'true' };
  const child = spawn(process.execPath, ['--import', pathToFileURL(preload).href, 'deploy/runtime/server.mjs'], { cwd: fixture, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  t.after(async () => {
    if (child.exitCode === null) {
      const exited = new Promise(resolve => child.once('exit', resolve));
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
      else child.kill('SIGTERM');
      await exited;
    }
    await new Promise(resolve => cloudServer.close(resolve));
    cloud.close();
  });
  async function request(url, method = 'GET', body) {
    const response = await fetch(base + url, {
      method,
      headers: { 'Content-Type': 'application/json', Origin: `https://127.0.0.1:${port}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = await response.json();
    assert.ok(response.ok, `${method} ${url}: ${JSON.stringify(result)}`);
    return result;
  }
  async function waitFor(predicate, label) {
    for (let attempt = 0; attempt < 300; attempt++) {
      if (child.exitCode !== null) throw new Error(output);
      try {
        const status = await request('/api/backup/status');
        if (status.lastError) throw new Error(status.lastError);
        if (predicate(status)) return status;
      } catch (error) {
        if (!String(error.message).includes('fetch failed')) throw error;
      }
      await delay(200);
    }
    throw new Error(`Timed out waiting for ${label}: ${output}`);
  }
  for (let attempt = 0; attempt < 100 && !output.includes('Blog-to-Post ready'); attempt++) {
    if (child.exitCode !== null) throw new Error(output);
    await delay(100);
  }
  assert.match(output, /Blog-to-Post ready/);
  const article = await request('/api/articles', 'POST', { title: '备份测试', content: '原始正文' });
  await request('/api/settings/platform-publish/zhihu', 'PUT', { footerSlot: '迁移前页脚' });
  cloudDelayMs = 80;
  await request('/api/backup/configure', 'POST', {
    accountId: 'a'.repeat(32), databaseId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', token: 'test-token',
  });
  // During cloud upload/verifying, the website and health/versions endpoints must stay accessible (no 503).
  await waitFor(status => status.running && Boolean(status.progress), 'cloud upload in progress');
  const [homeRes, articlesRes, healthRes, versionsRes] = await Promise.all([
    fetch(base + '/'),
    fetch(base + '/api/articles'),
    fetch(base + '/__health'),
    fetch(base + '/api/backup/versions'),
  ]);
  assert.equal(homeRes.status, 200);
  assert.equal(articlesRes.status, 200);
  assert.equal(healthRes.status, 200);
  assert.equal(versionsRes.status, 200);
  cloudDelayMs = 0;

  const initial = await waitFor(status => status.lastSuccess && !status.running && !status.pending, 'initial cloud backup');
  assert.match(initial.lastFingerprint ?? '', /^[a-f0-9]{64}$/);
  assert.equal((await request('/api/settings/platform-publish')).zhihu.footerSlot, '迁移前页脚');
  const initialVersion = (await request('/api/backup/versions'))[0];
  assert.equal(initialVersion.kind, 'daily');
  assert.equal(initialVersion.summary?.counts?.articles, 1);
  assert.equal(initialVersion.scopes?.task_logs, false);
  assert.equal(initialVersion.summary?.counts?.publishTasks, 0);

  const overview = await request('/api/backup/overview');
  assert.equal(overview.highlights.articlesTotal, 1);
  assert.equal(overview.categories.length, 6);
  assert.equal(overview.categories.find((c) => c.key === 'task_logs')?.backupSupported, false);
  assert.equal(overview.categories.find((c) => c.key === 'task_logs')?.enabled, false);

  // Read-only queries (which mutate Miniflare's _cf_METADATA) must NOT trigger another backup loop.
  for (let i = 0; i < 3; i++) {
    assert.equal((await fetch(base + '/__health')).status, 200);
    await request('/api/articles');
  }
  await delay(7500);
  const afterReads = await request('/api/backup/status');
  assert.equal(afterReads.running, false);
  assert.equal(afterReads.pending, false);
  assert.equal(afterReads.lastSuccess, initial.lastSuccess);
  assert.equal(afterReads.lastVersionId, initial.lastVersionId);

  // Real business write must trigger exactly one realtime backup and return to idle.
  await request(`/api/articles/${article.id}`, 'PUT', { content: '更新后的正文' });
  const afterWrite = await waitFor(status => status.lastSuccess > initial.lastSuccess && !status.running && !status.pending, 'realtime synchronization');
  assert.equal((await fetch(base + '/__health')).status, 200);
  await request('/api/articles');
  await delay(7000);
  const stableAfterWrite = await request('/api/backup/status');
  assert.equal(stableAfterWrite.running, false);
  assert.equal(stableAfterWrite.pending, false);
  assert.equal(stableAfterWrite.lastSuccess, afterWrite.lastSuccess);

  // Update scopes to exclude task_logs and caches, verify trimmed backup syncs and records scopes.
  await request('/api/backup/scopes', 'POST', {
    scopes: { articles: true, accounts: true, publications: true, ai_and_settings: true, task_logs: false, caches: false },
  });
  const afterScopeChange = await waitFor(
    status => status.lastSuccess > afterWrite.lastSuccess && !status.running && !status.pending,
    'scoped backup synchronization',
  );
  const scopedVersions = await request('/api/backup/versions');
  assert.equal(scopedVersions[0].scopes?.task_logs, false);
  assert.equal(scopedVersions[0].scopes?.caches, false);
  assert.equal(scopedVersions[0].summary?.counts?.articles, 1);
  assert.equal(scopedVersions[0].summary?.counts?.publishTasks, 0);
  assert.equal(afterScopeChange.scopes?.task_logs, false);

  await request('/api/backup/verify', 'POST', { versionId: initialVersion.id });
  await request('/api/backup/restore', 'POST', { versionId: initialVersion.id });
  await waitFor(status => status.lastRestore?.versionId === initialVersion.id && !status.running, 'restore');
  assert.equal((await request(`/api/articles/${article.id}`)).content, '原始正文');
  const postRestore = await waitFor(status => status.lastSuccess > afterScopeChange.lastSuccess && !status.running && !status.pending, 'post-restore sync');
  assert.ok(postRestore.lastVersionId);

  // Delete one version and verify remaining list shrinks cleanly.
  const beforeDelete = await request('/api/backup/versions');
  assert.equal(beforeDelete.length >= 2, true);
  const deleted = await request('/api/backup/delete-version', 'POST', { versionId: beforeDelete[beforeDelete.length - 1].id });
  assert.equal(deleted.versions.length, beforeDelete.length - 1);

  // Clear cloud backups in clear_only mode -> must pause auto-sync and NOT auto-reupload.
  const cleared = await request('/api/backup/clear', 'POST', { mode: 'clear_only' });
  assert.equal(cleared.versions.length, 0);
  assert.equal(cleared.status.paused, true);
  assert.equal((await request('/api/backup/versions')).length, 0);
  await delay(6500);
  const stillPaused = await request('/api/backup/status');
  assert.equal(stillPaused.paused, true);
  assert.equal(stillPaused.running, false);
  assert.equal((await request('/api/backup/versions')).length, 0);

  // Rebuild cloud backup with current scopes -> must unpause and produce 1 clean version.
  await request('/api/backup/clear', 'POST', { mode: 'rebuild' });
  const rebuilt = await waitFor(status => status.lastSuccess && !status.running && !status.pending, 'rebuilt cloud backup');
  assert.equal(rebuilt.paused, false);
  const rebuiltVersions = await request('/api/backup/versions');
  assert.equal(rebuiltVersions.length, 1);
  assert.equal(rebuiltVersions[0].scopes?.task_logs, false);
  assert.equal(rebuiltVersions[0].scopes?.caches, false);
  // Cached repeat call & explicit ?fresh=1 bypass should both return consistent versions.
  const cachedVersions = await request('/api/backup/versions');
  assert.deepEqual(cachedVersions.map((v) => v.id), rebuiltVersions.map((v) => v.id));
  const freshVersions = await request('/api/backup/versions?fresh=1');
  assert.deepEqual(freshVersions.map((v) => v.id), rebuiltVersions.map((v) => v.id));

  assert.equal(cloud.prepare("SELECT count(*) AS n FROM btp_backup_versions WHERE state = 'complete'").get().n >= 1, true);
  const leakedWorkFiles = readdirSync(path.join(fixture, 'data', 'backup', 'work'))
    .filter(name => name.endsWith('-wal') || name.endsWith('-shm'));
  assert.deepEqual(leakedWorkFiles, []);
});

test('one-click web bootstrap restore recovers articles, prompts, and encrypted credentials on a brand-new server with a different ENCRYPTION_KEY', { timeout: 150000 }, async (t) => {
  const fixtureA = path.join(root, 'deployment-artifacts', `backup-bootstrap-a-${Date.now()}`);
  const fixtureB = path.join(root, 'deployment-artifacts', `backup-bootstrap-b-${Date.now()}`);
  for (const dir of [fixtureA, fixtureB]) {
    mkdirSync(dir, { recursive: true });
    for (const file of ['deploy/runtime', 'migrations', 'src/worker/schema.sql', 'dist/client', 'dist/blog_to_post/index.js', 'dist/blog_to_post/wrangler.json']) {
      const destination = path.join(dir, file);
      mkdirSync(path.dirname(destination), { recursive: true });
      cpSync(path.join(root, file), destination, { recursive: true });
    }
  }
  // Server B has a newer migration that Server A's backup did not yet contain.
  writeFileSync(
    path.join(fixtureB, 'migrations', '0099_restore_drill_probe.sql'),
    'CREATE TABLE IF NOT EXISTS restore_drill_probe (id INTEGER PRIMARY KEY);',
  );

  const capturedAuthHeaders = [];
  const mockAiServer = createServer((request, response) => {
    capturedAuthHeaders.push(request.headers.authorization ?? null);
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'gpt-test' }] }));
  });
  await new Promise(resolve => mockAiServer.listen(0, '127.0.0.1', resolve));
  const mockAiPort = mockAiServer.address().port;

  const cloud = new DatabaseSync(':memory:');
  const cloudServer = createServer(async (request, response) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const commands = body.batch ?? [body];
      if (body.batch) cloud.exec('BEGIN');
      try {
        const result = commands.map(({ sql, params = [] }) => ({ success: true, results: cloud.prepare(sql).all(...params), meta: { size_after: 4096 } }));
        if (body.batch) cloud.exec('COMMIT');
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ success: true, result }));
      } catch (error) {
        if (body.batch) cloud.exec('ROLLBACK');
        throw error;
      }
    } catch {
      response.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ success: false, errors: [{ code: 1000 }] }));
    }
  });
  await new Promise(resolve => cloudServer.listen(0, '127.0.0.1', resolve));
  const cloudPort = cloudServer.address().port;
  for (const dir of [fixtureA, fixtureB]) {
    writeFileSync(
      path.join(dir, 'mock-cloud.mjs'),
      `const original = globalThis.fetch; globalThis.fetch = (input, options) => String(input).startsWith('https://api.cloudflare.com/client/v4/accounts/') ? original('http://127.0.0.1:${cloudPort}/query', options) : original(input, options);`,
    );
  }

  const activeChildren = [];
  async function stopChild(child) {
    if (!child || child.exitCode !== null) return;
    const exited = new Promise(resolve => child.once('exit', resolve));
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
    else child.kill('SIGTERM');
    await exited;
  }
  t.after(async () => {
    for (const child of activeChildren) await stopChild(child);
    await new Promise(resolve => cloudServer.close(resolve));
    await new Promise(resolve => mockAiServer.close(resolve));
    cloud.close();
  });

  async function launchServer({ cwd, port, dataDir, encryptionKey }) {
    const preload = path.join(cwd, 'mock-cloud.mjs');
    const env = { ...process.env, ENCRYPTION_KEY: encryptionKey, ENVIRONMENT: 'development', DATA_DIR: dataDir, PORT: String(port), HOST: '127.0.0.1', DISABLE_SCHEDULED: 'true' };
    const child = spawn(process.execPath, ['--import', pathToFileURL(preload).href, 'deploy/runtime/server.mjs'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    activeChildren.push(child);
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    for (let attempt = 0; attempt < 120 && !output.includes('Blog-to-Post ready'); attempt++) {
      if (child.exitCode !== null) throw new Error(output);
      await delay(100);
    }
    assert.match(output, /Blog-to-Post ready/);
    const base = `http://127.0.0.1:${port}`;
    async function request(url, method = 'GET', body) {
      const response = await fetch(base + url, {
        method,
        headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${port}` },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const result = await response.json();
      assert.ok(response.ok, `${method} ${url}: ${JSON.stringify(result)}`);
      return result;
    }
    async function waitFor(predicate, label, { allowError = false } = {}) {
      for (let attempt = 0; attempt < 300; attempt++) {
        if (child.exitCode !== null) throw new Error(output);
        try {
          const status = await request('/api/backup/status');
          if (!allowError && status.lastError) throw new Error(status.lastError);
          if (predicate(status)) return status;
        } catch (error) {
          if (!String(error.message).includes('fetch failed')) throw error;
        }
        await delay(200);
      }
      throw new Error(`Timed out waiting for ${label}: ${output}`);
    }
    return { child, request, waitFor };
  }

  const creds = { accountId: 'a'.repeat(32), databaseId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', token: 'test-token' };

  // 1. Server A (ENCRYPTION_KEY = aa..aa): create data + encrypted AI provider and back up to cloud.
  const serverA = await launchServer({ cwd: fixtureA, port: 18478, dataDir: path.join(fixtureA, 'data-a'), encryptionKey: 'aa'.repeat(32) });
  const createdArticle = await serverA.request('/api/articles', 'POST', { title: '异机一键恢复测试', content: '来自旧服务器的数据' });
  await serverA.request('/api/settings/platform-publish/zhihu', 'PUT', { footerSlot: '旧服务器页脚' });
  const createdProvider = await serverA.request('/api/ai/providers', 'POST', {
    name: 'TestProvider',
    protocol: 'openai-compatible',
    baseUrl: `http://127.0.0.1:${mockAiPort}/v1`,
    apiKey: 'sk-old-server-secret-key',
    defaultModel: 'gpt-test',
    enabled: true,
  });
  await serverA.request('/api/backup/configure', 'POST', creds);
  await serverA.waitFor(status => status.lastSuccess && !status.running && !status.pending, 'server A initial backup');
  await stopChild(serverA.child);

  // 2. Server B (brand-new empty DATA_DIR, DIFFERENT ENCRYPTION_KEY = bb..bb, newer migration 0099).
  const dataB = path.join(fixtureB, 'data-b');
  const serverB = await launchServer({ cwd: fixtureB, port: 18479, dataDir: dataB, encryptionKey: 'bb'.repeat(32) });
  const preRestoreLocal = await serverB.request('/api/articles', 'POST', { title: '恢复前本地数据', content: '失败时不得丢失' });
  assert.equal((await serverB.request('/api/backup/status')).configured, false);

  // Discover existing cloud backups read-only.
  const discovered = await serverB.request('/api/backup/discover', 'POST', creds);
  assert.equal(discovered.initialized, true);
  assert.equal(discovered.versions.length >= 1, true);
  assert.equal(discovered.versions[0].summary?.counts?.articles, 1);

  // Fault injection: corrupt a cloud chunk -> bootstrap restore must fail cleanly without touching Server B's local DB.
  const targetChunk = cloud.prepare('SELECT id, payload FROM btp_backup_chunks LIMIT 1').get();
  cloud.prepare('UPDATE btp_backup_chunks SET payload = ? WHERE id = ?').run('corrupted-payload', targetChunk.id);
  await serverB.request('/api/backup/bootstrap-restore', 'POST', { ...creds, versionId: discovered.versions[0].id });
  const failedStatus = await serverB.waitFor(status => !status.running && Boolean(status.lastError), 'corrupted chunk failure', { allowError: true });
  assert.match(failedStatus.lastError, /分片校验失败/);
  assert.equal(failedStatus.configured, false);
  assert.equal((await serverB.request(`/api/articles/${preRestoreLocal.id}`)).content, '失败时不得丢失');
  // Repair the mock chunk and run real one-click bootstrap restore.
  cloud.prepare('UPDATE btp_backup_chunks SET payload = ? WHERE id = ?').run(targetChunk.payload, targetChunk.id);

  const started = await serverB.request('/api/backup/bootstrap-restore', 'POST', { ...creds, versionId: discovered.versions[0].id });
  assert.equal(started.accepted, true);
  const restoredStatus = await serverB.waitFor(
    status => status.lastRestore?.versionId === discovered.versions[0].id && !status.running,
    'server B bootstrap restore',
  );
  assert.equal(restoredStatus.configured, true);
  assert.equal(restoredStatus.pending, false);

  // Verify restored articles, prompts, and REAL Worker-side AES-GCM decryption of Server A's encrypted API key!
  assert.equal((await serverB.request(`/api/articles/${createdArticle.id}`)).content, '来自旧服务器的数据');
  assert.equal((await serverB.request('/api/settings/platform-publish')).zhihu.footerSlot, '旧服务器页脚');
  const modelsResult = await serverB.request(`/api/ai/providers/${createdProvider.id}/models`);
  assert.equal(modelsResult.models.includes('gpt-test'), true);
  assert.equal(capturedAuthHeaders.at(-1), 'Bearer sk-old-server-secret-key');

  // Verify newer migration 0099 was automatically applied to the restored 0015 snapshot without restart!
  const dbBFile = globSync(path.join(dataB, 'd1/**/*.sqlite').replaceAll('\\', '/')).find(f => path.basename(f) !== 'metadata.sqlite');
  const checkB = new DatabaseSync(dbBFile, { readOnly: true });
  try {
    assert.ok(checkB.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'restore_drill_probe'").get());
  } finally { checkB.close(); }

  // Verify idle stability after restoring latest (no redundant upload loop).
  await delay(6500);
  const idleB = await serverB.request('/api/backup/status');
  assert.equal(idleB.running, false);
  assert.equal(idleB.pending, false);
  assert.equal(idleB.lastSuccess, restoredStatus.lastSuccess);

  // 3. Restart Server B (still with ENCRYPTION_KEY = bb..bb) and confirm data + REAL decryption survive restart!
  await stopChild(serverB.child);
  const serverB2 = await launchServer({ cwd: fixtureB, port: 18479, dataDir: dataB, encryptionKey: 'bb'.repeat(32) });
  assert.equal((await serverB2.request(`/api/articles/${createdArticle.id}`)).content, '来自旧服务器的数据');
  assert.equal((await serverB2.request('/api/settings/platform-publish')).zhihu.footerSlot, '旧服务器页脚');
  capturedAuthHeaders.length = 0;
  const modelsAfterRestart = await serverB2.request(`/api/ai/providers/${createdProvider.id}/models`);
  assert.equal(modelsAfterRestart.models.includes('gpt-test'), true);
  assert.equal(capturedAuthHeaders.at(-1), 'Bearer sk-old-server-secret-key');
  assert.equal((await serverB2.request('/api/backup/status')).configured, true);
  assert.equal((await serverB2.request('/api/backup/status')).pending, false);
});
