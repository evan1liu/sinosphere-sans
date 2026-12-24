ALTER TABLE drawings ADD COLUMN session_id TEXT;

CREATE INDEX IF NOT EXISTS idx_drawings_session
  ON drawings (session_id, created_at ASC);
