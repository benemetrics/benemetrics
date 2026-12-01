CREATE TABLE "source_map_chunks" (
	"app_id" uuid,
	"checksum" text,
	"bytes" bytea NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "source_map_chunks_pkey" PRIMARY KEY("app_id","checksum")
);
--> statement-breakpoint
ALTER TABLE "source_map_chunks" ADD CONSTRAINT "source_map_chunks_app_id_apps_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE;