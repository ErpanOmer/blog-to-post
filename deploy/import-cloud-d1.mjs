import path from 'node:path';
import { D1BackupStore } from './runtime/backup-d1.mjs';
import { importSQLiteToD1 } from './runtime/d1-import.mjs';
import { readSecret } from './runtime/secret-prompt.mjs';

function option(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main() {
  const accountId = option('--account-id');
  const databaseId = option('--database-id');
  const source = option('--source');
  if (!accountId || !databaseId || !source || !path.isAbsolute(source)) {
    throw new Error('用法：node deploy/import-cloud-d1.mjs --account-id ACCOUNT_ID --database-id DATABASE_ID --source SQLite绝对路径');
  }
  const token = await readSecret('Cloudflare API Token：');
  const result = await importSQLiteToD1(source, new D1BackupStore({ accountId, databaseId, token }));
  console.log(`已导入并校验 ${result.length} 个数据表。`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : '导入失败');
  process.exitCode = 1;
});
