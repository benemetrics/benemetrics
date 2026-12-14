-- Custom SQL migration file, put your code below! --
-- Each project's app count, which caps a project at 200 apps.
UPDATE "projects" SET "app_count" = (SELECT count(*) FROM "apps" WHERE "apps"."project_id" = "projects"."id");--> statement-breakpoint
-- The admin group's rule (adminRuleId in db/schema/permissions.ts), linked to
-- every existing project; the server sets its group from OIDC_ADMIN_GROUP.
INSERT INTO "permission_rules" ("id", "name", "group", "is_enabled", "can_write")
VALUES ('00000000-0000-7000-8000-000000000001', 'OIDC administrators', 'admin', true, true);--> statement-breakpoint
INSERT INTO "permission_rules_projects" ("permission_rule_id", "project_id")
SELECT '00000000-0000-7000-8000-000000000001', "id" FROM "projects";
