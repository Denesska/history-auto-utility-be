-- "Alt document" (type OTHER): name, free note, and documents without a car (idempotent, no data change).
-- Apply BEFORE the new code starts, and the backend BEFORE the new app (the old backend refuses `title`/`notes`).
--   psql -v ON_ERROR_STOP=1 "<DATABASE_URL without ?schema=...>" -f prisma/sql/2026-12-30-document-other-title-notes.sql

BEGIN;

ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "title" VARCHAR(100);
ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "notes" VARCHAR(1000);

-- An OTHER document may belong to a person instead of a car (personal accounts only).
ALTER TABLE "Document" ALTER COLUMN "car_id" DROP NOT NULL;
ALTER TABLE "Document" ADD COLUMN IF NOT EXISTS "user_id" INTEGER;
ALTER TABLE "Document" DROP CONSTRAINT IF EXISTS "Document_user_id_fkey";
ALTER TABLE "Document" ADD CONSTRAINT "Document_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX IF NOT EXISTS "Document_user_id_idx" ON "Document"("user_id");
-- Prisma can't express this CHECK nor the partial index below.
ALTER TABLE "Document" DROP CONSTRAINT IF EXISTS "Document_car_or_user_check";
ALTER TABLE "Document" ADD CONSTRAINT "Document_car_or_user_check"
  CHECK ("car_id" IS NOT NULL OR "user_id" IS NOT NULL);

-- Reminder bookkeeping for those documents has no car either.
ALTER TABLE "DocumentReminderSent" ALTER COLUMN "car_id" DROP NOT NULL;
ALTER TABLE "ReminderSnooze" ALTER COLUMN "car_id" DROP NOT NULL;
-- NULLs are distinct in the existing unique index, so car-less rows need their own.
CREATE UNIQUE INDEX IF NOT EXISTS "DocumentReminderSent_carless_key"
  ON "DocumentReminderSent"("user_id", "doc_type", "expiry_date", "days_before")
  WHERE "car_id" IS NULL;

COMMIT;
