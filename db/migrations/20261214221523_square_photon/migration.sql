DROP VIEW "active_apps";--> statement-breakpoint
ALTER TABLE "apps" ADD COLUMN "allowed_origins" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "apps" ADD CONSTRAINT "apps_allowed_origins_frontend" CHECK ("platform" = 'frontend' or cardinality("allowed_origins") = 0);--> statement-breakpoint
CREATE VIEW "active_apps" AS (select "id", "project_id", "active", "name", "platform", "allowed_origins", "public_key", "updated_at" from "apps" where "apps"."active" = true);