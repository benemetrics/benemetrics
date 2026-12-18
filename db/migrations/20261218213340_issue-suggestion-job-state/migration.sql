ALTER TABLE "issue_suggestions" ADD COLUMN "generation_id" uuid DEFAULT uuidv7() NOT NULL;--> statement-breakpoint
ALTER TABLE "issue_suggestions" ADD COLUMN "failed" boolean DEFAULT false NOT NULL;