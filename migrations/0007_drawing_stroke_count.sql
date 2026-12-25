-- Add precomputed stroke_count for O(1) stroke-count queries alongside binary BLOB strokes_json,
-- and drop idx_wall_credits_count (100% redundant prefix of idx_wall_credits_rank).
ALTER TABLE drawings ADD COLUMN stroke_count INTEGER;

DROP INDEX IF EXISTS idx_wall_credits_count;
