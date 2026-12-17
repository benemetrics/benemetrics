DROP TABLE "alert_channel_email_secrets";--> statement-breakpoint
DROP TABLE "alert_channel_msteams_secrets";--> statement-breakpoint
DROP TABLE "alert_channel_opsgenie_secrets";--> statement-breakpoint
DROP TABLE "alert_channel_pagerduty_secrets";--> statement-breakpoint
DROP TABLE "alert_channel_rocketchat_secrets";--> statement-breakpoint
DROP TABLE "alert_channel_slack_secrets";--> statement-breakpoint
DROP TABLE "alert_channel_victorops_secrets";--> statement-breakpoint
DROP TABLE "alert_channel_webhook_secrets";--> statement-breakpoint
ALTER TABLE "alert_channel_email" DROP COLUMN "host";--> statement-breakpoint
ALTER TABLE "alert_channel_email" DROP COLUMN "port";--> statement-breakpoint
ALTER TABLE "alert_channel_email" DROP COLUMN "user";--> statement-breakpoint
ALTER TABLE "alert_channel_opsgenie" DROP COLUMN "region";--> statement-breakpoint
ALTER TABLE "alert_channel_victorops" DROP COLUMN "routing_key";--> statement-breakpoint
ALTER TABLE "alert_channel_webhook" DROP COLUMN "url";