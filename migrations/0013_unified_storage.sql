CREATE TABLE IF NOT EXISTS app_storage_entries (
  kind TEXT NOT NULL CHECK (kind IN ('kv', 'r2')),
  key TEXT NOT NULL,
  expiration INTEGER,
  metadata TEXT,
  size INTEGER NOT NULL,
  revision TEXT NOT NULL,
  PRIMARY KEY (kind, key)
);

CREATE TABLE IF NOT EXISTS app_storage_chunks (
  kind TEXT NOT NULL,
  key TEXT NOT NULL,
  revision TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (kind, key, revision, chunk_index),
  FOREIGN KEY (kind, key) REFERENCES app_storage_entries(kind, key) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS app_storage_migrations (
  name TEXT PRIMARY KEY,
  completed_at INTEGER NOT NULL,
  details TEXT NOT NULL
);
