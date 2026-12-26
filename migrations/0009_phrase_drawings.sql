CREATE TABLE IF NOT EXISTS phrase_drawings (
  id TEXT PRIMARY KEY,
  phrase TEXT NOT NULL,
  region TEXT NOT NULL DEFAULT 'other',
  dir TEXT NOT NULL DEFAULT 'h',
  stroke_count INTEGER NOT NULL,
  char_count INTEGER NOT NULL,
  owner_id TEXT,
  display_name TEXT,
  session_id TEXT,
  strokes_blob BLOB NOT NULL,
  meta_blob BLOB,
  kerning_json TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_phrase_drawings_phrase_created
  ON phrase_drawings (phrase, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_phrase_drawings_region_created
  ON phrase_drawings (region, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_phrase_drawings_created
  ON phrase_drawings (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_phrase_drawings_owner_created
  ON phrase_drawings (owner_id, created_at DESC);

CREATE TABLE IF NOT EXISTS phrase_kerning_pairs (
  pair_key TEXT PRIMARY KEY,
  left_char TEXT NOT NULL,
  right_char TEXT NOT NULL,
  dir TEXT NOT NULL DEFAULT 'h',
  sample_count INTEGER NOT NULL DEFAULT 0,
  sum_kern_em REAL NOT NULL DEFAULT 0,
  sum_edge_gap_em REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_phrase_kerning_pairs_dir_count
  ON phrase_kerning_pairs (dir, sample_count DESC);
