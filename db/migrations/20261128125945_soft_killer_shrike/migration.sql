ALTER TABLE "alert_channels" ALTER COLUMN "config" SET DATA TYPE jsonb USING "config"::jsonb;--> statement-breakpoint
ALTER TABLE "alert_channels" ALTER COLUMN "config" SET DEFAULT '{}';