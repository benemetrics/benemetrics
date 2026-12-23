import {
  boolean, index, pgTable, text,
  uniqueIndex, uuid,
} from "drizzle-orm/pg-core";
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
  (table) => [
    uniqueIndex().on(table.name),
    index().on(table.group),
  ],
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
  (table) => [
    uniqueIndex().on(table.identityId),
    index("permission_grants_search_index").on(
      sql`lower(${table.identityId}) collate "C"`,
      table.id,
    ),
  ],
);

export const permissionsGrantsProjects = pgTable(
  "permission_grants_projects",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    permissionGrantId: uuid("permission_grant_id")
      .notNull()
      .references(() => permissionGrants.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
  },
  (t) => [uniqueIndex().on(t.permissionGrantId, t.projectId)],
);

export const permissionsRulesProjects = pgTable(
  "permission_rules_projects",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    permissionRuleId: uuid("permission_rule_id")
      .notNull()
      .references(() => permissionRules.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
  },
  (t) => [uniqueIndex().on(t.permissionRuleId, t.projectId)],
);

export const adminRuleId = "00000000-0000-7000-8000-000000000001";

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
