CREATE TABLE "app_sdks" (
	"app_id" uuid PRIMARY KEY,
	"platform" text NOT NULL,
	"token_hash" text NOT NULL UNIQUE,
	"token_prefix" text NOT NULL,
	"created_by" text NOT NULL,
	"last_used_at" timestamp with time zone,
	CONSTRAINT "app_sdks_platform" CHECK ("platform" in ('frontend', 'backend', 'mobile'))
);
--> statement-breakpoint
ALTER TABLE "source_map_chunks" DROP CONSTRAINT "source_map_chunks_app_id_apps_id_fkey";--> statement-breakpoint
ALTER TABLE "source_maps" DROP CONSTRAINT "source_maps_app_id_apps_id_fkey";--> statement-breakpoint
INSERT INTO "app_sdks" ("app_id", "platform", "token_hash", "token_prefix", "created_by", "last_used_at")
SELECT "source_map_tokens"."app_id", "apps"."platform", "token_hash", "token_prefix", "created_by", "last_used_at"
FROM "source_map_tokens" JOIN "apps" ON "apps"."id" = "source_map_tokens"."app_id"
WHERE "apps"."platform" <> 'service';--> statement-breakpoint
DROP TABLE "source_map_tokens";--> statement-breakpoint
ALTER TABLE "app_sdks" ADD CONSTRAINT "app_sdks_app_id_platform_apps_id_platform_fkey" FOREIGN KEY ("app_id","platform") REFERENCES "apps"("id","platform") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "source_map_chunks" ADD CONSTRAINT "source_map_chunks_app_id_app_sdks_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "app_sdks"("app_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "source_maps" ADD CONSTRAINT "source_maps_app_id_app_sdks_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "app_sdks"("app_id") ON DELETE CASCADE;