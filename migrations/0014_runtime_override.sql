CREATE TABLE IF NOT EXISTS app_runtime_override (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  value TEXT NOT NULL
);
