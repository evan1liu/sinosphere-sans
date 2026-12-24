-- Performance indexes to avoid full-table scans under concurrent traffic
CREATE INDEX IF NOT EXISTS idx_glyphs_count
  ON glyphs (drawing_count DESC, glyph_id);

CREATE INDEX IF NOT EXISTS idx_wall_credits_rank
  ON wall_credits (drawing_count DESC, updated_at DESC, id ASC);

CREATE INDEX IF NOT EXISTS idx_wall_credits_updated
  ON wall_credits (updated_at DESC)
  WHERE drawing_count > 0;
