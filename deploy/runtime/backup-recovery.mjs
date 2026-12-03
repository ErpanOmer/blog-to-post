import { DatabaseSync } from 'node:sqlite';

export function prepareRecoveredDatabase(dbPath, runtimeOverride) {
  const db = new DatabaseSync(dbPath);
  try {
    const marker = db.prepare("SELECT 1 FROM app_storage_migrations WHERE name = 'legacy-kv-r2-to-d1-v1'").get();
    if (!marker) throw new Error('备份尚未完成存储迁移');
    const now = Date.now();
    db.exec('PRAGMA foreign_keys = ON; BEGIN IMMEDIATE');
    try {
      db.prepare("UPDATE publish_tasks SET status = 'failed', errorData = ?, completedAt = ?, updatedAt = ? WHERE status = 'processing'")
        .run(JSON.stringify({ message: '恢复备份时任务被中断' }), now, now);
      db.prepare("UPDATE publish_tasks SET status = 'cancelled', completedAt = ?, updatedAt = ? WHERE status = 'pending' AND scheduleTime IS NOT NULL")
        .run(now, now);
      db.prepare("UPDATE article_publications SET status = 'failed', errorMessage = ?, completedAt = ?, updatedAt = ? WHERE status IN ('pending', 'publishing')")
        .run('恢复备份时任务被中断', now, now);
      if (runtimeOverride) {
        db.exec('CREATE TABLE IF NOT EXISTS app_runtime_override (id INTEGER PRIMARY KEY CHECK (id = 1), value TEXT NOT NULL)');
        db.prepare('INSERT INTO app_runtime_override (id, value) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value').run(runtimeOverride);
      }
      db.exec('COMMIT');
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  } finally { db.close(); }
}
