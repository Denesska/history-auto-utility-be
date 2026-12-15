-- Live snapshot fields on trip memories (idempotent, additive).
-- Apply by hand on dev (db push would drop the paused branch's extra objects):
--   psql "<DATABASE_URL without ?schema=...>" -f prisma/sql/2026-12-15-trip-moment-live.sql

ALTER TABLE "TripMoment" ADD COLUMN IF NOT EXISTS "altitude_m" DOUBLE PRECISION;
ALTER TABLE "TripMoment" ADD COLUMN IF NOT EXISTS "speed_kmh" DOUBLE PRECISION;
