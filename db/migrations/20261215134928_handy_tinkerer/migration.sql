CREATE TABLE "metric_cards" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"app_id" uuid NOT NULL,
	"position" double precision NOT NULL,
	"label" text NOT NULL,
	"metric" text NOT NULL,
	"dimension" text,
	"summary" text NOT NULL,
	"format" text NOT NULL,
	"suffix" text DEFAULT '' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "metric_cards_summary" CHECK ("summary" in ('p50', 'p75', 'p95', 'p99', 'mean', 'latest', 'per_minute', 'increase_per_minute')),
	CONSTRAINT "metric_cards_format" CHECK ("format" in ('duration', 'percent', 'number'))
);
--> statement-breakpoint
CREATE INDEX "metric_cards_app_id_index" ON "metric_cards" ("app_id");--> statement-breakpoint
ALTER TABLE "metric_cards" ADD CONSTRAINT "metric_cards_app_id_apps_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE;