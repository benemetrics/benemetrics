import { db } from "db";
import {
  adminRuleId,
  permissionRulePublicFields,
  permissionRules,
  permissionsRulesProjects,
} from "db/schema/permissions";
import { and, desc, eq, inArray, lt, ne, sql } from "drizzle-orm";
import { cursorLimit } from "../cursor";
import { one, whereNotNull } from "db/utils";

interface PermissionRuleInput {
  name: string;
  group: string;
  projectIds?: string[];
  isEnabled?: boolean;
  canWrite?: boolean;
}

// The admin rule (adminRuleId) is left out of every route: it is neither
// listed, changed nor deleted here.
export const permissionRuleDAO = {
  // The rule and its links in one statement; a missing project fails the
  // link's foreign key (409).
  create: (input: PermissionRuleInput) => {
    const projectIds = input.projectIds ?? [];
    const rule = db.$with("rule").as(
      db
        .insert(permissionRules)
        .values({
          name: input.name,
          group: input.group.toLowerCase(),
          isEnabled: input.isEnabled ?? false,
          canWrite: input.canWrite ?? false,
        })
        .returning(permissionRulePublicFields),
    );
    const links = db.$with("links").as(
      db.insert(permissionsRulesProjects).select(
        db
          .select({
            permissionRuleId: sql<string>`${rule.id}`.as("permission_rule_id"),
            projectId: sql<string>`unnest(${sql.param(projectIds)}::uuid[])`.as(
              "project_id",
            ),
          })
          .from(rule),
      ),
    );
    return db
      .with(rule, links)
      .select()
      .from(rule)
      .then((rows) => ({ ...one(rows), projectIds }));
  },

  // A page of rules, each with its linked projects named (at most 200).
  // Raw names in the subquery: Drizzle drops table names from columns in a
  // single-table select, which makes correlated references ambiguous.
  list: (options?: { cursor?: string; limit?: number }) =>
    db
      .select({
        ...permissionRulePublicFields,
        projects: sql<{ id: string; name: string }[]>`coalesce((
          select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name) order by p.name, p.id)
          from (
            select p.id, p.name from permission_rules_projects l
            join projects p on p.id = l.project_id
            where l.permission_rule_id = permission_rules.id
            order by p.name, p.id limit 200
          ) p
        ), '[]'::jsonb)`,
      })
      .from(permissionRules)
      .where(
        and(
          ne(permissionRules.id, adminRuleId),
          whereNotNull(lt, permissionRules.id, options?.cursor),
        ),
      )
      .orderBy(desc(permissionRules.id))
      .limit(cursorLimit(options?.limit)),

  // One statement: the row, then, when `projectIds` is given, the links it
  // drops and the ones it adds (links already there are kept). Undefined
  // fields are left as they are. An unknown or admin rule changes nothing.
  update: (id: string, data: Partial<PermissionRuleInput>) => {
    const projectIds = data.projectIds ?? null;
    const rule = db.$with("rule").as(
      db
        .update(permissionRules)
        .set({
          name: data.name,
          group: data.group?.toLowerCase(),
          isEnabled: data.isEnabled,
          canWrite: data.canWrite,
          // Always set, so a patch of the projects alone still returns the
          // row the link writes hang off.
          updatedAt: sql`now()`,
        })
        .where(
          and(eq(permissionRules.id, id), ne(permissionRules.id, adminRuleId)),
        )
        .returning(permissionRulePublicFields),
    );
    const dropped = db
      .$with("dropped")
      .as(
        db
          .delete(permissionsRulesProjects)
          .where(
            and(
              inArray(
                permissionsRulesProjects.permissionRuleId,
                db.select({ id: rule.id }).from(rule),
              ),
              sql`${permissionsRulesProjects.projectId} <> all(${sql.param(projectIds)}::uuid[])`,
            ),
          ),
      );
    const added = db.$with("added").as(
      db
        .insert(permissionsRulesProjects)
        .select(
          db
            .select({
              permissionRuleId: sql<string>`${rule.id}`.as(
                "permission_rule_id",
              ),
              projectId:
                sql<string>`unnest(${sql.param(projectIds)}::uuid[])`.as(
                  "project_id",
                ),
            })
            .from(rule),
        )
        .onConflictDoNothing(),
    );
    return db
      .with(rule, dropped, added)
      .select({
        id: rule.id,
        name: rule.name,
        group: rule.group,
        isEnabled: rule.isEnabled,
        canWrite: rule.canWrite,
        updatedAt: rule.updatedAt,
        // The links as written, or as they were when `projectIds` is absent.
        projectIds: sql<
          string[]
        >`coalesce(${sql.param(projectIds)}::uuid[], array(
          select l.project_id from permission_rules_projects l
          where l.permission_rule_id = "rule"."id" limit 200))`,
      })
      .from(rule)
      .then(([row]) => row);
  },

  // The links cascade with the rule.
  delete: (id: string) =>
    db
      .delete(permissionRules)
      .where(
        and(eq(permissionRules.id, id), ne(permissionRules.id, adminRuleId)),
      ),

  // The admin rule follows OIDC_ADMIN_GROUP; the server sets it on start.
  setAdminGroup: (group: string) =>
    db
      .update(permissionRules)
      .set({ group: group.toLowerCase() })
      .where(eq(permissionRules.id, adminRuleId)),
};
