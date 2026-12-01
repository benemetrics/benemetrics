CREATE TABLE "app_services" (
	"app_id" uuid PRIMARY KEY,
	"platform" text DEFAULT 'service' NOT NULL,
	"log_config" jsonb,
	"scrape_config" jsonb,
	CONSTRAINT "app_services_platform" CHECK ("platform" = 'service')
);
--> statement-breakpoint
ALTER TABLE "apps" DROP COLUMN "log_config";--> statement-breakpoint
ALTER TABLE "apps" DROP COLUMN "scrape_config";--> statement-breakpoint
ALTER TABLE "apps" ADD CONSTRAINT "apps_id_platform_unique" UNIQUE("id","platform");--> statement-breakpoint
ALTER TABLE "app_services" ADD CONSTRAINT "app_services_app_id_platform_apps_id_platform_fkey" FOREIGN KEY ("app_id","platform") REFERENCES "apps"("id","platform") ON DELETE CASCADE;