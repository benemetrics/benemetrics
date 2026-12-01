DROP INDEX "alert_rule_channels_rule_id_index";--> statement-breakpoint
ALTER TABLE "alert_rule_channels" DROP COLUMN "id";--> statement-breakpoint
ALTER TABLE "alert_rule_channels" ADD PRIMARY KEY ("rule_id","channel_id");--> statement-breakpoint
ALTER TABLE "alert_channels" ALTER COLUMN "config" DROP DEFAULT;--> statement-breakpoint
CREATE INDEX "alert_rule_channels_channel_id_index" ON "alert_rule_channels" ("channel_id");