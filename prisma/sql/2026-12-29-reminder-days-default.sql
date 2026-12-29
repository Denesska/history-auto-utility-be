-- All reminder days on by default (idempotent). Code already writes them for new rows; this keeps the DB default in step.
--   psql "<DATABASE_URL without ?schema=...>" -f prisma/sql/2026-12-29-reminder-days-default.sql

ALTER TABLE "UserSettings" ALTER COLUMN "expiry_reminder_days" SET DEFAULT ARRAY[30, 14, 7, 3, 1, 0];

-- Accounts still on one of the two earlier defaults ([7] until 2026-10-22, then [7,3,1,0]). Someone who picked exactly
-- one of these by hand cannot be told apart. Changes user data, so it is NOT run by default; uncomment to apply:
-- UPDATE "UserSettings" SET "expiry_reminder_days" = ARRAY[30, 14, 7, 3, 1, 0]
--   WHERE "expiry_reminder_days" IN (ARRAY[7], ARRAY[7, 3, 1, 0]);
