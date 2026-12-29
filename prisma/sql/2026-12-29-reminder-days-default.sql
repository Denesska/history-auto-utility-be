-- All reminder days on by default, and when the user chose the days themselves (idempotent). Apply BEFORE the new code starts.
--   psql "<DATABASE_URL without ?schema=...>" -f prisma/sql/2026-12-29-reminder-days-default.sql

BEGIN;

ALTER TABLE "UserSettings" ALTER COLUMN "expiry_reminder_days" SET DEFAULT ARRAY[30, 14, 7, 3, 1, 0];
ALTER TABLE "UserSettings" ADD COLUMN IF NOT EXISTS "reminder_days_set_at" TIMESTAMP(3);

-- Accounts still on one of the two earlier defaults ([7] until 2026-10-22, then [7,3,1,0]). On prod this was already
-- done for 14 accounts on 2026-12-29 with the owner's approval; this catches rows created with the old code since.
UPDATE "UserSettings" SET "expiry_reminder_days" = ARRAY[30, 14, 7, 3, 1, 0]
  WHERE "reminder_days_set_at" IS NULL AND "expiry_reminder_days" IN (ARRAY[7], ARRAY[7, 3, 1, 0]);

-- Any other value was picked by hand. The exact moment is unknown: `updated_at` is the closest there is.
UPDATE "UserSettings" SET "reminder_days_set_at" = "updated_at"
  WHERE "reminder_days_set_at" IS NULL AND "expiry_reminder_days" <> ARRAY[30, 14, 7, 3, 1, 0];

COMMIT;
