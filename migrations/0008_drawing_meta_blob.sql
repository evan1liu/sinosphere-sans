-- Add nullable compact binary ('K1') drawing telemetry metadata column.
-- Existing rows stay NULL (0 bytes), zero index changes, strokes_json ('S2') untouched.
ALTER TABLE drawings ADD COLUMN meta_blob BLOB;
