ALTER TABLE "apps" ADD COLUMN "active" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_app_id_apps_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id");--> statement-breakpoint
ALTER TABLE "source_maps" ADD CONSTRAINT "source_maps_app_id_app_sdks_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "app_sdks"("app_id");--> statement-breakpoint
CREATE VIEW "active_apps" AS (select "id", "project_id", "active", "name", "platform", "public_key", "updated_at" from "apps" where "apps"."active" = true);