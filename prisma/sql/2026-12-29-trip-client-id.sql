-- Offline adding in Trips: the id the phone gives an item, so a repeated send is stored once (idempotent, additive).
-- Apply BEFORE the new code starts, and the backend BEFORE the new app (the old backend refuses `client_id`).
--   psql -v ON_ERROR_STOP=1 "<DATABASE_URL without ?schema=...>" -f prisma/sql/2026-12-29-trip-client-id.sql

BEGIN;

ALTER TABLE "TripExpense" ADD COLUMN IF NOT EXISTS "client_id" VARCHAR(36);
ALTER TABLE "TripMoment" ADD COLUMN IF NOT EXISTS "client_id" VARCHAR(36);

CREATE TABLE IF NOT EXISTS "TripExpenseClientMerge" (
    "user_id" INTEGER NOT NULL,
    "client_id" VARCHAR(36) NOT NULL,
    "expense_id" INTEGER NOT NULL,
    "by_user_name" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TripExpenseClientMerge_pkey" PRIMARY KEY ("user_id", "client_id"),
    CONSTRAINT "TripExpenseClientMerge_expense_id_fkey" FOREIGN KEY ("expense_id") REFERENCES "TripExpense"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "TripExpenseClientMerge_expense_id_idx" ON "TripExpenseClientMerge"("expense_id");
CREATE UNIQUE INDEX IF NOT EXISTS "TripExpense_user_id_client_id_key" ON "TripExpense"("user_id", "client_id");
CREATE UNIQUE INDEX IF NOT EXISTS "TripMoment_user_id_client_id_key" ON "TripMoment"("user_id", "client_id");

COMMIT;
