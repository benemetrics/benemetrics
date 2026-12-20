CREATE TABLE "ai_connection" (
	"id" boolean PRIMARY KEY DEFAULT true,
	"base_url" text NOT NULL,
	"model" text NOT NULL,
	"api_key" text,
	CONSTRAINT "ai_connection_single" CHECK ("id")
);
--> statement-breakpoint
CREATE TABLE "app_ai_settings" (
	"app_id" uuid PRIMARY KEY,
	"daily_limit" integer,
	"auto_min_rate" real,
	"quota_day" date,
	"quota_used" integer DEFAULT 0 NOT NULL,
	"send_source" boolean DEFAULT true NOT NULL,
	CONSTRAINT "app_ai_settings_rate_needs_limit" CHECK ("auto_min_rate" is null or "daily_limit" is not null),
	CONSTRAINT "app_ai_settings_quota_used" CHECK ("quota_used" >= 0),
	CONSTRAINT "app_ai_settings_positive" CHECK (("daily_limit" is null or "daily_limit" > 0) and ("auto_min_rate" is null or "auto_min_rate" > 0))
);
--> statement-breakpoint
CREATE TABLE "issue_suggestions" (
	"issue_id" uuid PRIMARY KEY,
	"generation_id" uuid DEFAULT uuidv7() NOT NULL,
	"failed" boolean DEFAULT false NOT NULL,
	"text" text,
	"model" text,
	"refs" jsonb,
	"commit" text,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP VIEW "active_apps";--> statement-breakpoint
ALTER TABLE "apps" ADD COLUMN "repo_url" text;--> statement-breakpoint
ALTER TABLE "apps" ADD COLUMN "repo_branch" text;--> statement-breakpoint
ALTER TABLE "source_maps" ADD COLUMN "sources_checksum" text;--> statement-breakpoint
CREATE INDEX "issue_suggestions_created_at_index" ON "issue_suggestions" ("created_at");--> statement-breakpoint
ALTER TABLE "app_ai_settings" ADD CONSTRAINT "app_ai_settings_app_id_apps_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "issue_suggestions" ADD CONSTRAINT "issue_suggestions_issue_id_issues_id_fkey" FOREIGN KEY ("issue_id") REFERENCES "issues"("id") ON DELETE CASCADE;--> statement-breakpoint
CREATE VIEW "active_apps" AS (select "id", "project_id", "active", "name", "platform", "allowed_origins", "repo_url", "repo_branch", "public_key", "updated_at" from "apps" where "apps"."active" = true);