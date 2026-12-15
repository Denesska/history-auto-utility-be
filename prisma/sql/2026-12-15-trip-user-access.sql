-- Single-trip sharing: TripUserAccess + notification types (idempotent, additive).
-- Apply by hand on dev (db push would drop the paused branch's extra objects):
--   psql "<DATABASE_URL without ?schema=...>" -f prisma/sql/2026-12-15-trip-user-access.sql
-- Run without a wrapping transaction (ALTER TYPE ... ADD VALUE).

ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'TRIP_SHARED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'TRIP_SHARE_ACCEPTED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'TRIP_SHARE_REMOVED';

CREATE TABLE IF NOT EXISTS "TripUserAccess" (
  "id" SERIAL NOT NULL,
  "trip_id" INTEGER NOT NULL,
  "user_id" INTEGER NOT NULL,
  "invited_by_user_id" INTEGER,
  "accepted_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TripUserAccess_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "TripUserAccess_trip_id_user_id_key" ON "TripUserAccess"("trip_id", "user_id");
CREATE INDEX IF NOT EXISTS "TripUserAccess_user_id_idx" ON "TripUserAccess"("user_id");
CREATE INDEX IF NOT EXISTS "TripUserAccess_trip_id_idx" ON "TripUserAccess"("trip_id");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'TripUserAccess_trip_id_fkey') THEN
    ALTER TABLE "TripUserAccess" ADD CONSTRAINT "TripUserAccess_trip_id_fkey"
      FOREIGN KEY ("trip_id") REFERENCES "Trip"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'TripUserAccess_user_id_fkey') THEN
    ALTER TABLE "TripUserAccess" ADD CONSTRAINT "TripUserAccess_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'TripUserAccess_invited_by_user_id_fkey') THEN
    ALTER TABLE "TripUserAccess" ADD CONSTRAINT "TripUserAccess_invited_by_user_id_fkey"
      FOREIGN KEY ("invited_by_user_id") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
