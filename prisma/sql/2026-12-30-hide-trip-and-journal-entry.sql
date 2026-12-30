-- "Remove for me": a trip or a shared journal entry hidden by one user.
-- Additive only and safe to repeat. Apply BEFORE starting the backend that uses these tables.

CREATE TABLE IF NOT EXISTS "trip_hidden" (
    "trip_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "trip_hidden_pkey" PRIMARY KEY ("trip_id", "user_id"),
    CONSTRAINT "trip_hidden_trip_id_fkey" FOREIGN KEY ("trip_id") REFERENCES "Trip"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "trip_hidden_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "trip_hidden_user_id_idx" ON "trip_hidden"("user_id");

CREATE TABLE IF NOT EXISTS "blog_entry_hidden" (
    "blog_entry_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "blog_entry_hidden_pkey" PRIMARY KEY ("blog_entry_id", "user_id"),
    CONSTRAINT "blog_entry_hidden_blog_entry_id_fkey" FOREIGN KEY ("blog_entry_id") REFERENCES "BlogEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "blog_entry_hidden_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "blog_entry_hidden_user_id_idx" ON "blog_entry_hidden"("user_id");
