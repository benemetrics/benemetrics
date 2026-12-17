CREATE TABLE "project_tracker_links" (
	"project_id" uuid PRIMARY KEY,
	"connection_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"external_key" text NOT NULL,
	"issue_type_id" text
);
--> statement-breakpoint
ALTER TABLE "project_tracker_links" ADD CONSTRAINT "project_tracker_links_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "project_tracker_links" ADD CONSTRAINT "project_tracker_links_connection_id_connections_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "connections"("id") ON DELETE CASCADE;