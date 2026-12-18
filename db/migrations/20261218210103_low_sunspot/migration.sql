CREATE TABLE "issue_suggestions" (
	"issue_id" uuid PRIMARY KEY,
	"text" text,
	"model" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "issue_suggestions_created_at_index" ON "issue_suggestions" ("created_at");--> statement-breakpoint
ALTER TABLE "issue_suggestions" ADD CONSTRAINT "issue_suggestions_issue_id_issues_id_fkey" FOREIGN KEY ("issue_id") REFERENCES "issues"("id") ON DELETE CASCADE;