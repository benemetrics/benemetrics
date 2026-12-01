CREATE TABLE "alert_channels" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"name" text NOT NULL,
	"type" text NOT NULL,
	"config" text DEFAULT '{}' NOT NULL,
	"project_id" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "alert_rule_channels" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"rule_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "alert_rules" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"name" text NOT NULL,
	"trigger" text DEFAULT 'threshold' NOT NULL,
	"metric" text,
	"operator" text,
	"threshold" real,
	"window_seconds" integer,
	"measurement" text,
	"percentile" real,
	"app_id" uuid NOT NULL,
	"is_enabled" boolean DEFAULT true NOT NULL,
	"last_triggered_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "apps" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"number" serial UNIQUE,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"platform" text NOT NULL,
	"public_key" text NOT NULL UNIQUE,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "feature_flags" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"key" text NOT NULL,
	"description" text DEFAULT '',
	"type" text NOT NULL,
	"value" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"project_id" uuid NOT NULL,
	"rollout_percentage" integer DEFAULT 100 NOT NULL,
	"primary_metric" text DEFAULT 'conversion' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "flag_segments" (
	"flag_id" uuid,
	"segment_id" uuid,
	"position" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "flag_segments_pkey" PRIMARY KEY("flag_id","segment_id")
);
--> statement-breakpoint
CREATE TABLE "flag_variants" (
	"flag_id" uuid,
	"key" text,
	"name" text NOT NULL,
	"value" jsonb NOT NULL,
	"weight" integer NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "flag_variants_pkey" PRIMARY KEY("flag_id","key")
);
--> statement-breakpoint
CREATE TABLE "issues" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"app_id" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"status" text DEFAULT 'unresolved' NOT NULL,
	"resolved_at" timestamp with time zone,
	"first_release" text,
	"last_seen" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "permission_grants" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"identity_id" text NOT NULL,
	"label" text,
	"is_enabled" boolean DEFAULT false NOT NULL,
	"can_write" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "permission_rules" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"name" text NOT NULL,
	"group" text NOT NULL,
	"is_enabled" boolean DEFAULT false NOT NULL,
	"can_write" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "permission_grants_projects" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"permission_grant_id" uuid NOT NULL,
	"project_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "permission_rules_projects" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"permission_rule_id" uuid NOT NULL,
	"project_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"name" text NOT NULL,
	"description" text DEFAULT '',
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "segment_rules" (
	"segment_id" uuid,
	"position" integer,
	"attribute" text NOT NULL,
	"operator" text NOT NULL,
	"value" jsonb NOT NULL,
	CONSTRAINT "segment_rules_pkey" PRIMARY KEY("segment_id","position")
);
--> statement-breakpoint
CREATE TABLE "segments" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT ''
);
--> statement-breakpoint
CREATE TABLE "source_map_tokens" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"app_id" uuid NOT NULL UNIQUE,
	"token_hash" text NOT NULL,
	"token_prefix" text NOT NULL,
	"created_by" text NOT NULL,
	"last_used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "source_maps" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7(),
	"app_id" uuid NOT NULL,
	"release" text NOT NULL,
	"dist" text,
	"filename" text NOT NULL,
	"map_json" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "source_maps_app_id_release_dist_filename_unique" UNIQUE NULLS NOT DISTINCT("app_id","release","dist","filename")
);
--> statement-breakpoint
CREATE INDEX "alert_channels_project_id_index" ON "alert_channels" ("project_id");--> statement-breakpoint
CREATE INDEX "alert_rule_channels_rule_id_index" ON "alert_rule_channels" ("rule_id");--> statement-breakpoint
CREATE INDEX "alert_rules_app_id_index" ON "alert_rules" ("app_id");--> statement-breakpoint
CREATE INDEX "apps_project_id_index" ON "apps" ("project_id");--> statement-breakpoint
CREATE INDEX "feature_flags_key_index" ON "feature_flags" ("key");--> statement-breakpoint
CREATE INDEX "feature_flags_status_index" ON "feature_flags" ("status");--> statement-breakpoint
CREATE INDEX "feature_flags_project_id_index" ON "feature_flags" ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "feature_flags_project_id_key_index" ON "feature_flags" ("project_id","key");--> statement-breakpoint
CREATE INDEX "flag_segments_segment_id_index" ON "flag_segments" ("segment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "issues_app_id_fingerprint_index" ON "issues" ("app_id","fingerprint");--> statement-breakpoint
CREATE INDEX "issues_app_id_status_last_seen_index" ON "issues" ("app_id","status","last_seen");--> statement-breakpoint
CREATE INDEX "issues_app_id_created_at_index" ON "issues" ("app_id","created_at");--> statement-breakpoint
CREATE INDEX "issues_last_seen_index" ON "issues" ("last_seen");--> statement-breakpoint
CREATE UNIQUE INDEX "permission_grants_identity_id_index" ON "permission_grants" ("identity_id");--> statement-breakpoint
CREATE UNIQUE INDEX "permission_rules_name_index" ON "permission_rules" ("name");--> statement-breakpoint
CREATE INDEX "segments_project_id_index" ON "segments" ("project_id");--> statement-breakpoint
CREATE INDEX "source_map_tokens_token_hash_index" ON "source_map_tokens" ("token_hash");--> statement-breakpoint
ALTER TABLE "alert_channels" ADD CONSTRAINT "alert_channels_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "alert_rule_channels" ADD CONSTRAINT "alert_rule_channels_rule_id_alert_rules_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "alert_rules"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "alert_rule_channels" ADD CONSTRAINT "alert_rule_channels_channel_id_alert_channels_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "alert_channels"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "alert_rules" ADD CONSTRAINT "alert_rules_app_id_apps_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "apps" ADD CONSTRAINT "apps_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "feature_flags" ADD CONSTRAINT "feature_flags_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "flag_segments" ADD CONSTRAINT "flag_segments_flag_id_feature_flags_id_fkey" FOREIGN KEY ("flag_id") REFERENCES "feature_flags"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "flag_segments" ADD CONSTRAINT "flag_segments_segment_id_segments_id_fkey" FOREIGN KEY ("segment_id") REFERENCES "segments"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "flag_variants" ADD CONSTRAINT "flag_variants_flag_id_feature_flags_id_fkey" FOREIGN KEY ("flag_id") REFERENCES "feature_flags"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "issues" ADD CONSTRAINT "issues_app_id_apps_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "permission_grants_projects" ADD CONSTRAINT "permission_grants_projects_WfhI4HSJd0p5_fkey" FOREIGN KEY ("permission_grant_id") REFERENCES "permission_grants"("id");--> statement-breakpoint
ALTER TABLE "permission_grants_projects" ADD CONSTRAINT "permission_grants_projects_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "permission_rules_projects" ADD CONSTRAINT "permission_rules_projects_5H2ZsM6DHAWP_fkey" FOREIGN KEY ("permission_rule_id") REFERENCES "permission_rules"("id");--> statement-breakpoint
ALTER TABLE "permission_rules_projects" ADD CONSTRAINT "permission_rules_projects_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "segment_rules" ADD CONSTRAINT "segment_rules_segment_id_segments_id_fkey" FOREIGN KEY ("segment_id") REFERENCES "segments"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "segments" ADD CONSTRAINT "segments_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "source_map_tokens" ADD CONSTRAINT "source_map_tokens_app_id_apps_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "source_maps" ADD CONSTRAINT "source_maps_app_id_apps_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE;