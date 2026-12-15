ALTER TABLE "source_maps" DROP CONSTRAINT "source_maps_app_id_app_sdks_app_id_fkey";--> statement-breakpoint
DROP TABLE "source_map_chunks";--> statement-breakpoint
ALTER TABLE "source_maps" ADD COLUMN "checksum" text NOT NULL;--> statement-breakpoint
ALTER TABLE "source_maps" DROP COLUMN "map_json";--> statement-breakpoint
ALTER TABLE "source_maps" DROP COLUMN "updated_at";