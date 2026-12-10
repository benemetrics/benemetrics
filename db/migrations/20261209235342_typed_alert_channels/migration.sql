CREATE TABLE "alert_channel_email" (
	"channel_id" uuid PRIMARY KEY,
	"host" text,
	"from" text,
	"to" text,
	"port" integer,
	"user" text
);
--> statement-breakpoint
CREATE TABLE "alert_channel_email_secrets" (
	"channel_id" uuid PRIMARY KEY,
	"password" text
);
--> statement-breakpoint
CREATE TABLE "alert_channel_msteams" (
	"channel_id" uuid PRIMARY KEY
);
--> statement-breakpoint
CREATE TABLE "alert_channel_msteams_secrets" (
	"channel_id" uuid PRIMARY KEY,
	"webhookUrl" text
);
--> statement-breakpoint
CREATE TABLE "alert_channel_opsgenie" (
	"channel_id" uuid PRIMARY KEY,
	"priority" text,
	"region" text,
	"responders" jsonb,
	"tags" jsonb
);
--> statement-breakpoint
CREATE TABLE "alert_channel_opsgenie_secrets" (
	"channel_id" uuid PRIMARY KEY,
	"api_key" text
);
--> statement-breakpoint
CREATE TABLE "alert_channel_pagerduty" (
	"channel_id" uuid PRIMARY KEY,
	"severity" text,
	"custom_details" jsonb
);
--> statement-breakpoint
CREATE TABLE "alert_channel_pagerduty_secrets" (
	"channel_id" uuid PRIMARY KEY,
	"routing_key" text
);
--> statement-breakpoint
CREATE TABLE "alert_channel_rocketchat" (
	"channel_id" uuid PRIMARY KEY
);
--> statement-breakpoint
CREATE TABLE "alert_channel_rocketchat_secrets" (
	"channel_id" uuid PRIMARY KEY,
	"webhookUrl" text
);
--> statement-breakpoint
CREATE TABLE "alert_channel_slack" (
	"channel_id" uuid PRIMARY KEY,
	"channel" text
);
--> statement-breakpoint
CREATE TABLE "alert_channel_slack_secrets" (
	"channel_id" uuid PRIMARY KEY,
	"token" text,
	"webhookUrl" text
);
--> statement-breakpoint
CREATE TABLE "alert_channel_victorops" (
	"channel_id" uuid PRIMARY KEY,
	"routing_key" text,
	"message_type" text,
	"entity_display_name" text
);
--> statement-breakpoint
CREATE TABLE "alert_channel_victorops_secrets" (
	"channel_id" uuid PRIMARY KEY,
	"api_key" text
);
--> statement-breakpoint
CREATE TABLE "alert_channel_webhook" (
	"channel_id" uuid PRIMARY KEY,
	"url" text
);
--> statement-breakpoint
CREATE TABLE "alert_channel_webhook_secrets" (
	"channel_id" uuid PRIMARY KEY,
	"secret" text,
	"headers" jsonb
);
--> statement-breakpoint
ALTER TABLE "alert_channel_email" ADD CONSTRAINT "alert_channel_email_channel_id_alert_channels_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "alert_channels"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "alert_channel_email_secrets" ADD CONSTRAINT "alert_channel_email_secrets_ySTLDBBRfSdR_fkey" FOREIGN KEY ("channel_id") REFERENCES "alert_channel_email"("channel_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "alert_channel_msteams" ADD CONSTRAINT "alert_channel_msteams_channel_id_alert_channels_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "alert_channels"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "alert_channel_msteams_secrets" ADD CONSTRAINT "alert_channel_msteams_secrets_jv7C7rWDlJJJ_fkey" FOREIGN KEY ("channel_id") REFERENCES "alert_channel_msteams"("channel_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "alert_channel_opsgenie" ADD CONSTRAINT "alert_channel_opsgenie_channel_id_alert_channels_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "alert_channels"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "alert_channel_opsgenie_secrets" ADD CONSTRAINT "alert_channel_opsgenie_secrets_HfVvZMCaJM5F_fkey" FOREIGN KEY ("channel_id") REFERENCES "alert_channel_opsgenie"("channel_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "alert_channel_pagerduty" ADD CONSTRAINT "alert_channel_pagerduty_channel_id_alert_channels_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "alert_channels"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "alert_channel_pagerduty_secrets" ADD CONSTRAINT "alert_channel_pagerduty_secrets_gPWrphE34eR3_fkey" FOREIGN KEY ("channel_id") REFERENCES "alert_channel_pagerduty"("channel_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "alert_channel_rocketchat" ADD CONSTRAINT "alert_channel_rocketchat_channel_id_alert_channels_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "alert_channels"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "alert_channel_rocketchat_secrets" ADD CONSTRAINT "alert_channel_rocketchat_secrets_BSruDGns74Of_fkey" FOREIGN KEY ("channel_id") REFERENCES "alert_channel_rocketchat"("channel_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "alert_channel_slack" ADD CONSTRAINT "alert_channel_slack_channel_id_alert_channels_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "alert_channels"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "alert_channel_slack_secrets" ADD CONSTRAINT "alert_channel_slack_secrets_QY91dq5VrNsP_fkey" FOREIGN KEY ("channel_id") REFERENCES "alert_channel_slack"("channel_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "alert_channel_victorops" ADD CONSTRAINT "alert_channel_victorops_channel_id_alert_channels_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "alert_channels"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "alert_channel_victorops_secrets" ADD CONSTRAINT "alert_channel_victorops_secrets_5dVVLxz6822Z_fkey" FOREIGN KEY ("channel_id") REFERENCES "alert_channel_victorops"("channel_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "alert_channel_webhook" ADD CONSTRAINT "alert_channel_webhook_channel_id_alert_channels_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "alert_channels"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "alert_channel_webhook_secrets" ADD CONSTRAINT "alert_channel_webhook_secrets_bPTLLF23c2lT_fkey" FOREIGN KEY ("channel_id") REFERENCES "alert_channel_webhook"("channel_id") ON DELETE CASCADE;