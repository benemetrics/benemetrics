ALTER TABLE "jobs" ADD COLUMN "last_error" text;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "active" boolean DEFAULT true NOT NULL;--> statement-breakpoint
CREATE INDEX "jobs_project_id_index" ON "jobs" (("payload"->>'projectId'));--> statement-breakpoint
CREATE INDEX "jobs_failing_index" ON "jobs" ("id" DESC NULLS LAST) WHERE "attempts" >= 3;--> statement-breakpoint
ALTER TABLE "alert_channels" DROP CONSTRAINT "alert_channels_project_id_projects_id_fkey", ADD CONSTRAINT "alert_channels_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id");--> statement-breakpoint
ALTER TABLE "feature_flags" DROP CONSTRAINT "feature_flags_project_id_projects_id_fkey", ADD CONSTRAINT "feature_flags_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id");--> statement-breakpoint
ALTER TABLE "segments" DROP CONSTRAINT "segments_project_id_projects_id_fkey", ADD CONSTRAINT "segments_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id");