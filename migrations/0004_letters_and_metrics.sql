-- Persisted short-URL letters and anonymous aggregate product counters
CREATE TABLE IF NOT EXISTS letters (
  id TEXT PRIMARY KEY,
  owner_id TEXT,
  to_name TEXT NOT NULL DEFAULT '',
  from_name TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  paper TEXT NOT NULL DEFAULT 'washi',
  ink TEXT NOT NULL DEFAULT 'sumi',
  dir TEXT NOT NULL DEFAULT 'h',
  seal TEXT NOT NULL DEFAULT 'gong',
  views INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_letters_created ON letters(created_at DESC);

CREATE TABLE IF NOT EXISTS site_metrics (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
