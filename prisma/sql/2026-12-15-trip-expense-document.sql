-- Trip expense -> vignette Document link, and shared receipt files (idempotent, additive).
-- Apply by hand on dev (db push would drop the paused branch's extra objects):
--   psql "<DATABASE_URL without ?schema=...>" -f prisma/sql/2026-12-15-trip-expense-document.sql

ALTER TABLE "TripExpense" ADD COLUMN IF NOT EXISTS "document_id" INTEGER;
CREATE UNIQUE INDEX IF NOT EXISTS "TripExpense_document_id_key" ON "TripExpense"("document_id");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'TripExpense_document_id_fkey') THEN
    ALTER TABLE "TripExpense"
      ADD CONSTRAINT "TripExpense_document_id_fkey"
      FOREIGN KEY ("document_id") REFERENCES "Document"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- uploaded_files.file_key no longer unique: mirrored attachments share the stored object.
DROP INDEX IF EXISTS "uploaded_files_file_key_key";
CREATE INDEX IF NOT EXISTS "uploaded_files_file_key_idx" ON "uploaded_files"("file_key");
