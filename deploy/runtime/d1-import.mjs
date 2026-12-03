import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const MAX_ROW_BYTES = 1900000;
const quote = (name) => `"${name.replaceAll('"', '""')}"`;

function normalize(value) {
  if (typeof value === 'bigint') {
    const number = Number(value);
    if (!Number.isSafeInteger(number)) throw new Error('存在超出 D1 安全整数范围的数据');
    return number;
  }
  if (value instanceof Uint8Array) throw new Error('发现未分块的二进制字段，无法安全迁移到 D1');
  return value;
}

function rowValues(row, columns) {
  const values = columns.map((name) => normalize(row[name]));
  const bytes = values.reduce((total, value) => total + (typeof value === 'string' ? Buffer.byteLength(value) : 16), 0);
  if (bytes > MAX_ROW_BYTES) throw new Error('存在超过 D1 单行安全限制的数据，请先分块');
  return values;
}

function orderedTables(db, definitions) {
  const pending = new Map(definitions.map((item) => [item.name, item]));
  const ordered = [];
  while (pending.size) {
    let progress = false;
    for (const [name, item] of pending) {
      const dependencies = db.prepare(`PRAGMA foreign_key_list(${quote(name)})`).all().map((row) => row.table);
      if (dependencies.some((dependency) => dependency !== name && pending.has(dependency))) continue;
      ordered.push(item);
      pending.delete(name);
      progress = true;
    }
    if (!progress) throw new Error('数据库存在循环外键，无法自动导入');
  }
  return ordered;
}

export async function importSQLiteToD1(sourcePath, store) {
  const db = new DatabaseSync(sourcePath, { readOnly: true });
  try {
    if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('源数据库完整性检查失败');
    const definitions = db.prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' ORDER BY type, name").all();
    const tables = orderedTables(db, definitions.filter((item) => item.type === 'table'));
    if (tables.some((table) => table.name.startsWith('btp_backup_'))) throw new Error('源数据库包含保留的备份表名');
    for (const item of definitions) {
      if (Buffer.byteLength(item.sql) > 100000) throw new Error('数据库结构超过 D1 SQL 长度限制');
      if (/\bWITHOUT\s+ROWID\b/i.test(item.sql)) throw new Error('存在不支持的 WITHOUT ROWID 数据表');
    }
    const reports = [];
    for (const table of tables) {
      const info = db.prepare(`PRAGMA table_info(${quote(table.name)})`).all();
      if (info.length > 100) throw new Error('数据表列数超过 D1 限制');
      const columns = info.map((column) => column.name);
      const primary = info.filter((column) => column.pk).sort((a, b) => a.pk - b.pk).map((column) => column.name);
      const order = primary.length ? primary.map(quote).join(', ') : 'rowid';
      const statement = db.prepare(`SELECT * FROM ${quote(table.name)} ORDER BY ${order}`);
      statement.setReadBigInts(true);
      const hash = createHash('sha256');
      let count = 0;
      for (const row of statement.iterate()) {
        hash.update(JSON.stringify(rowValues(row, columns)) + '\n');
        count++;
      }
      reports.push({ ...table, columns, order, count, sha256: hash.digest('hex') });
    }
    const existing = await store.query("SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*' AND name NOT GLOB 'btp_backup_*'");
    if (existing.length) throw new Error('目标 D1 包含业务表，请使用空数据库，避免覆盖现有数据');
    const schema = [
      ...tables.map((item) => ({ sql: item.sql })),
      ...definitions.filter((item) => item.type === 'index').map((item) => ({ sql: item.sql })),
    ];
    if (schema.length) await store.batch(schema);
    for (const table of reports) {
      const statement = db.prepare(`SELECT * FROM ${quote(table.name)} ORDER BY ${table.order}`);
      statement.setReadBigInts(true);
      let batch = [];
      for (const row of statement.iterate()) {
        const values = rowValues(row, table.columns);
        const placeholders = values.map((value) => value === null ? 'NULL' : typeof value === 'number' ? (Number.isInteger(value) ? 'CAST(? AS INTEGER)' : 'CAST(? AS REAL)') : '?').join(', ');
        const sql = `INSERT INTO ${quote(table.name)} (${table.columns.map(quote).join(', ')}) VALUES (${placeholders})`;
        batch.push({ sql, params: values.filter((value) => value !== null) });
        if (batch.length === 5) { await store.batch(batch); batch = []; }
      }
      if (batch.length) await store.batch(batch);
    }
    const trailing = definitions.filter((item) => item.type === 'view' || item.type === 'trigger').map((item) => ({ sql: item.sql }));
    if (trailing.length) await store.batch(trailing);
    for (const table of reports) {
      const hash = createHash('sha256');
      let count = 0;
      for (;;) {
        const rows = await store.query(`SELECT * FROM ${quote(table.name)} ORDER BY ${table.order} LIMIT ? OFFSET ?`, [10, count]);
        for (const row of rows) hash.update(JSON.stringify(rowValues(row, table.columns)) + '\n');
        count += rows.length;
        if (rows.length < 10) break;
      }
      if (count !== table.count || hash.digest('hex') !== table.sha256) throw new Error(`数据表 ${table.name} 导入后校验失败`);
    }
    return reports.map(({ name, count, sha256 }) => ({ name, count, sha256 }));
  } finally { db.close(); }
}
