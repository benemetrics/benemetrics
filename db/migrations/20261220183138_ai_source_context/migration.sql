ALTER TABLE "app_ai_settings" ADD COLUMN "repo_url" text;--> statement-breakpoint
ALTER TABLE "app_ai_settings" ADD COLUMN "repo_branch" text;--> statement-breakpoint
ALTER TABLE "app_ai_settings" ADD COLUMN "send_source" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "issue_suggestions" ADD COLUMN "refs" jsonb;--> statement-breakpoint
ALTER TABLE "issue_suggestions" ADD COLUMN "commit" text;--> statement-breakpoint
ALTER TABLE "source_maps" ADD COLUMN "sources_checksum" text;