import { boolean, index, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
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
    // Every access check finds the rules of the caller's groups.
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
    // The admin identity search: a prefix, case-insensitive, in identity
    // order, as a range of a C-collation btree (see projects_search_index).
    index("permission_grants_search_index").on(
      sql`lower(${table.identityId}) collate "C"`,
      table.id,
    ),
  ],
);

// A user's projects are read source by source, each source's links in
// project order a page at a time: the unique (source, project) index serves
// that walk and the single-project probe, and keeps a project linked once
// per source (the updates add links with ON CONFLICT DO NOTHING). There is
// deliberately no project-only index: the planner would walk it in project
// order filtering by source, reading every link before it finds a user with
// few. Links go with their source and with their project (cascade).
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

// The admin group's rule: enabled, writable and linked to every project, so
// admins reach projects through the permission tables like everyone else. A
// migration seeds it and links the existing projects, project inserts link
// it, the server sets its group from OIDC_ADMIN_GROUP on start, and the rule
// routes neither list nor change it.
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
