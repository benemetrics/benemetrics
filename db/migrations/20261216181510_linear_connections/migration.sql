CREATE TABLE "connection_linear_secrets" (
	"connection_id" uuid PRIMARY KEY,
	"api_key" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "connections" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"name" text NOT NULL,
	"type" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "connections_type_index" ON "connections" ("type") WHERE "type" = 'linear';--> statement-breakpoint
ALTER TABLE "connection_linear_secrets" ADD CONSTRAINT "connection_linear_secrets_connection_id_connections_id_fkey" FOREIGN KEY ("connection_id") REFERENCES "connections"("id") ON DELETE CASCADE;