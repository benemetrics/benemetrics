DROP INDEX "apps_project_id_index";--> statement-breakpoint
ALTER TABLE "projects" DROP COLUMN "app_count";--> statement-breakpoint
CREATE INDEX "apps_project_id_id_index" ON "apps" ("project_id","id");