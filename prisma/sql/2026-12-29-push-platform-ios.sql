-- Push tokens of the iOS app (idempotent, additive). Apply BEFORE the new code starts.
--   psql "<DATABASE_URL without ?schema=...>" -f prisma/sql/2026-12-29-push-platform-ios.sql

ALTER TYPE "PushPlatform" ADD VALUE IF NOT EXISTS 'IOS' AFTER 'ANDROID';
