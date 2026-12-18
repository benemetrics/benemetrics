CREATE TABLE "app_ai_settings" (
	"app_id" uuid PRIMARY KEY,
	"daily_limit" integer,
	"auto_min_rate" real,
	CONSTRAINT "app_ai_settings_rate_needs_limit" CHECK ("auto_min_rate" is null or "daily_limit" is not null),
	CONSTRAINT "app_ai_settings_positive" CHECK (("daily_limit" is null or "daily_limit" > 0) and ("auto_min_rate" is null or "auto_min_rate" > 0))
);
--> statement-breakpoint
ALTER TABLE "app_ai_settings" ADD CONSTRAINT "app_ai_settings_app_id_apps_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE;