import { DatabaseSync } from 'node:sqlite';
import { openLocalConfig, sealLocalConfig } from './backup-crypto.mjs';

export const ENV_KEYS = ['ENCRYPTION_KEY', 'ENVIRONMENT', 'WEBSITE_BASE_URL', 'WEBSITE_ADMIN_TOKEN', 'WECHAT_RELAY_BASE_URL', 'WECHAT_RELAY_API_KEY', 'XHS_BROWSER_BASE_URL', 'XHS_BROWSER_API_KEY'];

function validateRuntime(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !/^[a-f0-9]{64}$/i.test(value.ENCRYPTION_KEY ?? '')) {
    throw new Error('备份的运行配置无效');
  }
  const result = {};
  for (const key of ENV_KEYS) {
    if (value[key] === undefined) continue;
    if (typeof value[key] !== 'string' || value[key].includes('\0') || value[key].length > 65536) {
      throw new Error('备份的运行配置无效');
    }
    result[key] = value[key];
  }
  return result;
}

export function sealRuntimeOverride(value, baseKey) {
  return sealLocalConfig(baseKey, validateRuntime(value));
}

export function applyRuntimeOverride(dbPath, baseEnvironment, baseKey) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  let values = baseEnvironment;
  try {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'app_runtime_override'").get()) {
      const row = db.prepare('SELECT value FROM app_runtime_override WHERE id = 1').get();
      if (row) values = validateRuntime(openLocalConfig(baseKey, row.value));
    }
  } finally { db.close(); }
  for (const key of ENV_KEYS) {
    if (values[key] === undefined) delete process.env[key];
    else process.env[key] = values[key];
  }
}
