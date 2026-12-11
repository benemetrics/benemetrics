CREATE TABLE "issue_regressions" (
	"issue_id" uuid,
	"release" text,
	CONSTRAINT "issue_regressions_pkey" PRIMARY KEY("issue_id","release")
);
--> statement-breakpoint
ALTER TABLE "issues" DROP COLUMN "first_release";--> statement-breakpoint
ALTER TABLE "issue_regressions" ADD CONSTRAINT "issue_regressions_issue_id_issues_id_fkey" FOREIGN KEY ("issue_id") REFERENCES "issues"("id") ON DELETE CASCADE;