ALTER TABLE "app_ai_settings" ADD COLUMN "quota_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "app_ai_settings" ADD COLUMN "quota_issue_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;