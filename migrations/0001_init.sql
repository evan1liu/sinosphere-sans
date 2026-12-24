CREATE TABLE IF NOT EXISTS glyphs (
  glyph_id TEXT PRIMARY KEY,
  char TEXT NOT NULL,
  drawing_count INTEGER NOT NULL DEFAULT 0,
  stroke_count INTEGER NOT NULL DEFAULT 0,
  dominant_group_key TEXT NOT NULL DEFAULT '0',
  mean_strokes_json TEXT NOT NULL DEFAULT '[]',
  groups_json TEXT NOT NULL DEFAULT '{}',
  consensus_order_json TEXT NOT NULL DEFAULT '[]',
  dominant_share INTEGER NOT NULL DEFAULT 100,
  order_variants_json TEXT NOT NULL DEFAULT '{}',
  order_timeline_json TEXT NOT NULL DEFAULT '[]',
  atlas_json TEXT NOT NULL DEFAULT '{}',
  version INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS wall_credits (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  is_anonymous INTEGER NOT NULL DEFAULT 1,
  region TEXT NOT NULL DEFAULT 'other',
  drawing_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_wall_credits_count
  ON wall_credits (drawing_count DESC, updated_at DESC);

CREATE TABLE IF NOT EXISTS drawings (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  contributor_name TEXT NOT NULL,
  glyph_id TEXT NOT NULL,
  char TEXT NOT NULL,
  region TEXT NOT NULL DEFAULT 'other',
  strokes_json TEXT NOT NULL,
  matched_order TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_drawings_created
  ON drawings (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_drawings_glyph
  ON drawings (glyph_id, created_at DESC);

CREATE TABLE IF NOT EXISTS meta_offsets (
  key TEXT PRIMARY KEY,
  int_value INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
