import { randomUUID } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { restoreDatabaseSnapshot } from './backup-archive.mjs';
import { sealLocalConfig } from './backup-crypto.mjs';
import { prepareRecoveredDatabase } from './backup-recovery.mjs';
import { ENV_KEYS, sealRuntimeOverride } from './backup-runtime-env.mjs';

export async function restoreToDirectory({ store, selected = 'latest', token, accountId, databaseId, output }) {
  if (!output || !path.isAbsolute(output)) throw new Error('恢复目录必须使用绝对路径');
  const versionId = selected === 'latest' ? await store.latestVersionId() : selected;
  if (!versionId) throw new Error('云端没有可恢复的备份');
  const target = path.resolve(output);
  await mkdir(target, { mode: 0o700 });
  const stagedPath = path.join(target, `${randomUUID()}.sqlite`);
  const result = await restoreDatabaseSnapshot(store, versionId, stagedPath);
  const { env, config, dbRelativePath } = result.runtime ?? {};
  if (!env || !/^[a-f0-9]{64}$/i.test(env.ENCRYPTION_KEY ?? '') || !config ||
      !/^d1\/miniflare-D1DatabaseObject\/[a-f0-9]{64}\.sqlite$/i.test(dbRelativePath ?? '')) {
    throw new Error('备份缺少有效的服务器恢复配置');
  }
  const lines = [];
  for (const name of ENV_KEYS) {
    const value = env[name];
    if (value === undefined) continue;
    if (typeof value !== 'string' || /[\r\n\0]/.test(value)) throw new Error('备份的运行配置包含不支持的字符');
    lines.push(`${name}=${value}`);
  }
  prepareRecoveredDatabase(stagedPath, sealRuntimeOverride(env, env.ENCRYPTION_KEY));
  const dbPath = path.join(target, 'data', ...dbRelativePath.split('/'));
  await mkdir(path.dirname(dbPath), { recursive: true, mode: 0o700 });
  await rename(stagedPath, dbPath);
  await writeFile(path.join(target, 'runtime.env'), `${lines.join('\n')}\n`, { mode: 0o600, flag: 'wx' });
  const backupDir = path.join(target, 'data', 'backup');
  await mkdir(backupDir, { recursive: true, mode: 0o700 });
  const restoredConfig = { accountId, databaseId, token };
  await writeFile(path.join(backupDir, 'config.enc'), sealLocalConfig(env.ENCRYPTION_KEY, restoredConfig), { mode: 0o600, flag: 'wx' });
  return { output: target, versionId, dbPath };
}
