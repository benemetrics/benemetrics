import { pgTable, text, uniqueIndex, uuid, boolean } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm/sql";
import { isoTimestamp } from "./timestamps";
import { projects } from "./project";

export const permissionRules = pgTable(
  "permission_rules",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    name: text("name").notNull(),
    group: text("group").notNull(),
    isEnabled: boolean("is_enabled").notNull().default(false),
    canWrite: boolean("can_write").notNull().default(false),
    updatedAt: isoTimestamp("updated_at")
      .notNull()
      .default(sql`now()`)
      .$onUpdate(() => sql`now()`),
  },
  (table) => [uniqueIndex().on(table.name)],
);

export const permissionGrants = pgTable(
  "permission_grants",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    identityId: text("identity_id").notNull(),
    label: text("label"),
    isEnabled: boolean("is_enabled").notNull().default(false),
    canWrite: boolean("can_write").notNull().default(false),
    updatedAt: isoTimestamp("updated_at")
      .notNull()
      .default(sql`now()`)
      .$onUpdate(() => sql`now()`),
  },
  (table) => [uniqueIndex().on(table.identityId)],
);

export const permissionsGrantsProjects = pgTable("permission_grants_projects", {
  id: uuid("id")
    .default(sql`uuidv7()`)
    .primaryKey(),
  permissionGrantId: uuid("permission_grant_id")
    .notNull()
    .references(() => permissionGrants.id),
  projectId: uuid("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
});

export const permissionsRulesProjects = pgTable("permission_rules_projects", {
  id: uuid("id")
    .default(sql`uuidv7()`)
    .primaryKey(),
  permissionRuleId: uuid("permission_rule_id")
    .notNull()
    .references(() => permissionRules.id),
  projectId: uuid("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
});

export type PermissionGrantInsert = typeof permissionGrants.$inferInsert;

export const permissionRulePublicFields = {
  id: permissionRules.id,
  name: permissionRules.name,
  group: permissionRules.group,
  isEnabled: permissionRules.isEnabled,
  canWrite: permissionRules.canWrite,
  updatedAt: permissionRules.updatedAt,
};

export const permissionGrantPublicFields = {
  id: permissionGrants.id,
  identityId: permissionGrants.identityId,
  label: permissionGrants.label,
  isEnabled: permissionGrants.isEnabled,
  canWrite: permissionGrants.canWrite,
  updatedAt: permissionGrants.updatedAt,
};
