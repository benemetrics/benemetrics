CREATE TABLE "app_ai" (
	"app_id" uuid PRIMARY KEY,
	"platform" text DEFAULT 'ai' NOT NULL,
	"ai_config" jsonb,
	CONSTRAINT "app_ai_platform" CHECK ("platform" = 'ai')
);
--> statement-breakpoint
ALTER TABLE "app_ai" ADD CONSTRAINT "app_ai_app_id_platform_apps_id_platform_fkey" FOREIGN KEY ("app_id","platform") REFERENCES "apps"("id","platform") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "apps" DROP CONSTRAINT "apps_platform", ADD CONSTRAINT "apps_platform" CHECK ("platform" in ('frontend', 'backend', 'mobile', 'service', 'ai'));