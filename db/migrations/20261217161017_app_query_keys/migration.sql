CREATE TABLE "app_query_keys" (
	"app_id" uuid PRIMARY KEY,
	"token_hash" text NOT NULL UNIQUE,
	"token_prefix" text NOT NULL,
	"last_used_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "app_query_keys" ADD CONSTRAINT "app_query_keys_app_id_apps_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE;