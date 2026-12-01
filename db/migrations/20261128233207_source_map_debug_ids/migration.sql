ALTER TABLE "source_maps" ADD COLUMN "debug_id" uuid;--> statement-breakpoint
ALTER TABLE "source_maps" ALTER COLUMN "release" DROP NOT NULL;--> statement-breakpoint
CREATE INDEX "source_maps_app_id_debug_id_index" ON "source_maps" ("app_id","debug_id");