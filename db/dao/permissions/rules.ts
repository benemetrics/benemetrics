import { db } from "db";
import {
  adminRuleId,
  permissionRulePublicFields,
  permissionRules,
  permissionsRulesProjects,
} from "db/schema/permissions";
import { and, asc, desc, eq, gt, inArray, lt, ne, sql } from "drizzle-orm";
import { cursorLimit } from "../cursor";
import { projects } from "db/schema/project";
import { requiredRow, whereNotNull } from "db/utils";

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
      .then((rows) => ({ ...requiredRow(rows[0]), projectIds }));
  },

  // A page of rules, each with its number of links and its first 8 linked
  // projects named, in link-index order (project id): 8 index entries and a
  // count, however many projects a rule links. Raw names in the subqueries:
  // Drizzle drops table names from columns in a single-table select, which
  // makes correlated references ambiguous.
  list: (options?: { cursor?: string; limit?: number }) =>
    db
      .select({
        ...permissionRulePublicFields,
        projectCount: sql<number>`(select count(*)::int from permission_rules_projects l
          where l.permission_rule_id = permission_rules.id and exists (select 1 from projects p where p.id = l.project_id and p.active))`,
        projects: sql<{ id: string; name: string }[]>`coalesce((
          select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name) order by p.id)
          from (
            select l.project_id from permission_rules_projects l
            where l.permission_rule_id = permission_rules.id
              and exists (select 1 from projects p where p.id = l.project_id and p.active)
            order by l.project_id limit 8
          ) l
          join projects p on p.id = l.project_id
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

  // One rule as the list shows it, to refresh its row after a change.
  findById: (id: string) =>
    db
      .select({
        ...permissionRulePublicFields,
        projectCount: sql<number>`(select count(*)::int from permission_rules_projects l
          where l.permission_rule_id = permission_rules.id and exists (select 1 from projects p where p.id = l.project_id and p.active))`,
        projects: sql<{ id: string; name: string }[]>`coalesce((
          select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name) order by p.id)
          from (
            select l.project_id from permission_rules_projects l
            where l.permission_rule_id = permission_rules.id
              and exists (select 1 from projects p where p.id = l.project_id and p.active)
            order by l.project_id limit 8
          ) l
          join projects p on p.id = l.project_id
        ), '[]'::jsonb)`,
      })
      .from(permissionRules)
      .where(
        and(eq(permissionRules.id, id), ne(permissionRules.id, adminRuleId)),
      )
      .then(([row]) => row),

  // A page of the rule's linked projects, in link-index order (project id),
  // after the cursor. The admin rule's are not listed.
  projects: (id: string, options?: { cursor?: string; limit?: number }) =>
    db
      .select({ id: projects.id, name: projects.name })
      .from(permissionsRulesProjects)
      .innerJoin(projects, and(eq(projects.id, permissionsRulesProjects.projectId), eq(projects.active, true)))
      .where(
        and(
          eq(permissionsRulesProjects.permissionRuleId, id),
          ne(permissionsRulesProjects.permissionRuleId, adminRuleId),
          whereNotNull(gt, permissionsRulesProjects.projectId, options?.cursor),
        ),
      )
      .orderBy(asc(permissionsRulesProjects.projectId))
      .limit(cursorLimit(options?.limit)),

  // One statement: the row, the links it removes and the ones it adds
  // (already there: kept). A change, not the whole list, so a rule can link
  // any number of projects. A project in both lists is removed. Undefined
  // fields are left as they are. An unknown or admin rule changes nothing.
  update: (
    id: string,
    data: Partial<Omit<PermissionRuleInput, "projectIds">> & {
      addProjectIds?: string[];
      removeProjectIds?: string[];
    },
  ) => {
    const { removeProjectIds = [] } = data;
    const addProjectIds = (data.addProjectIds ?? []).filter(
      (projectId) => !removeProjectIds.includes(projectId),
    );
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
              sql`${permissionsRulesProjects.projectId} = any(${sql.param(removeProjectIds)}::uuid[])`,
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
                sql<string>`unnest(${sql.param(addProjectIds)}::uuid[])`.as(
                  "project_id",
                ),
            })
            .from(rule),
        )
        .onConflictDoNothing(),
    );
    return db
      .with(rule, dropped, added)
      .select()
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
