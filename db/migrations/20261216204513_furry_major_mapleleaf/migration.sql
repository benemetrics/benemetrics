CREATE TABLE "connection_jira_config" (
	"connection_id" uuid PRIMARY KEY,
	"site_url" text NOT NULL,
	"email" text NOT NULL,
	"project_id" text NOT NULL,
	"project_key" text NOT NULL,
	"issue_type_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "connection_jira_secrets" (
	"connection_id" uuid PRIMARY KEY,
	"api_token" text NOT NULL
);
--> statement-breakpoint
DROP INDEX "connections_type_index";--> statement-breakpoint
CREATE UNIQUE INDEX "connections_one_tracker" ON "connections" ((true));--> statement-breakpoint
ALTER TABLE "connection_jira_config" ADD CONSTRAINT "connection_jira_config_connection_id_connections_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "connections"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "connection_jira_secrets" ADD CONSTRAINT "connection_jira_secrets_connection_id_connections_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "connections"("id") ON DELETE CASCADE;