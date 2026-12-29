-- Sign in with Apple: Apple user identifier and encrypted refresh tokens on "User".
-- Additive only, safe to run twice. Apply BEFORE starting a backend built from this change
-- (Prisma reads every User column), even if Apple is not configured yet.

ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "apple_sub" TEXT;
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "apple_tokens" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "User_apple_sub_key" ON "User" ("apple_sub");
