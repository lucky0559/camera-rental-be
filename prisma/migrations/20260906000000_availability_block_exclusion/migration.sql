-- Database-native protection against overlapping manual availability blocks.
-- Resolve existing overlaps before deploying this migration.
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE "availability_blocks"
  ADD CONSTRAINT "availability_blocks_no_overlap"
  EXCLUDE USING gist (
    "equipment_id" WITH =,
    daterange("start_date", "end_date" + 1, '[)') WITH &&
  );
