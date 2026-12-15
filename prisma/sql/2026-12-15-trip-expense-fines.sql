-- New trip expense category FINES (idempotent, additive).
-- Apply by hand on dev (db push would drop the paused branch's extra objects):
--   psql "<DATABASE_URL without ?schema=...>" -f prisma/sql/2026-12-15-trip-expense-fines.sql

ALTER TYPE "TripExpenseCategory" ADD VALUE IF NOT EXISTS 'FINES' AFTER 'PARKING';
