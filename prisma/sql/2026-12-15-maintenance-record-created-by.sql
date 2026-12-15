-- Who logged a maintenance record (idempotent, additive). Used by the refuel duplicate detector:
-- two refuels by the SAME user are intentional, by DIFFERENT users of a shared car they are probably the same one.
-- Plain column, no FK (a deleted user must not touch records); NULL = unknown (legacy rows, imports).
-- Apply by hand on dev:
--   psql "<DATABASE_URL without ?schema=...>" -f prisma/sql/2026-12-15-maintenance-record-created-by.sql
ALTER TABLE "MaintenanceRecord" ADD COLUMN IF NOT EXISTS "created_by_user_id" INTEGER;
