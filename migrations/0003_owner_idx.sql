CREATE INDEX IF NOT EXISTS idx_drawings_owner
  ON drawings (owner_id, created_at DESC);
