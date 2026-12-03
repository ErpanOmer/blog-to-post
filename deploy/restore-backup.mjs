import path from 'node:path';
import { D1BackupStore } from './runtime/backup-d1.mjs';
import { restoreToDirectory } from './runtime/backup-disaster.mjs';
import { readSecret } from './runtime/secret-prompt.mjs';

function option(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main() {
  const accountId = option('--account-id');
  const databaseId = option('--database-id');
  const output = option('--output');
  const selected = option('--version') ?? 'latest';
  if (!accountId || !databaseId || !output || !path.isAbsolute(output)) {
    throw new Error('用法：node deploy/restore-backup.mjs --account-id ACCOUNT_ID --database-id DATABASE_ID --output 绝对路径 [--version 版本ID]');
  }
  const token = await readSecret('Cloudflare API Token：');
  const store = new D1BackupStore({ accountId, databaseId, token });
  const result = await restoreToDirectory({ store, selected, token, accountId, databaseId, output });
  console.log(`恢复文件已校验并写入 ${result.output}`);
  console.log('将 data 目录和 runtime.env 安装到新服务器的对应位置后启动应用。');
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : '恢复失败');
  process.exitCode = 1;
});
