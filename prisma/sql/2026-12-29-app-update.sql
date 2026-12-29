-- App update check: published versions and the app version each user last used.
-- Additive only. Apply BEFORE starting the backend that uses these tables.

CREATE TABLE IF NOT EXISTS "app_releases" (
    "platform" TEXT NOT NULL,
    "latest_version" TEXT NOT NULL,
    "latest_build" INTEGER,
    "min_version" TEXT,
    "min_build" INTEGER,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "app_releases_pkey" PRIMARY KEY ("platform")
);

CREATE TABLE IF NOT EXISTS "app_installations" (
    "user_id" INTEGER NOT NULL,
    "platform" TEXT NOT NULL,
    "app_version" TEXT NOT NULL,
    "app_build" INTEGER,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "remind_requested_at" TIMESTAMP(3),
    CONSTRAINT "app_installations_pkey" PRIMARY KEY ("user_id", "platform"),
    CONSTRAINT "app_installations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- Start from what the activity tracking already knows, so the admin list is filled from day one.
INSERT INTO "app_installations" ("user_id", "platform", "app_version", "last_seen_at")
SELECT DISTINCT ON ("user_id", "platform") "user_id", "platform", "app_version", "last_seen_at"
FROM "user_activity_days"
WHERE "platform" IN ('android', 'ios') AND "app_version" IS NOT NULL
ORDER BY "user_id", "platform", "date" DESC
ON CONFLICT ("user_id", "platform") DO NOTHING;

-- Newest Android app on Google Play when this was written (listing updated 2026-12-15).
-- Edit afterwards from Admin → App updates.
INSERT INTO "app_releases" ("platform", "latest_version") VALUES ('android', '0.6.4')
ON CONFLICT ("platform") DO NOTHING;
