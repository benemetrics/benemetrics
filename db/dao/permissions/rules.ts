import { db } from "db";
import {
  adminRuleId,
  permissionRulePublicFields,
  permissionRules,
  permissionsRulesProjects,
} from "db/schema/permissions";
import { and, asc, desc, eq, gt, inArray, lt, ne, sql } from "drizzle-orm";
import { cursorLimit } from "../cursor";
import { activeProjects } from "db/schema/project";
import { requiredRow, whereNotNull } from "db/utils";

interface PermissionRuleInput {
  name: string;
  group: string;
  projectIds?: string[];
  isEnabled?: boolean;
  canWrite?: boolean;
}

export const permissionRuleDAO = {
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

  list: (options?: { cursor?: string; limit?: number }) =>
    db
      .select({
        ...permissionRulePublicFields,
        projectCount: sql<number>`(select count(*)::int from permission_rules_projects l
          where l.permission_rule_id = permission_rules.id and exists (select 1 from active_projects p where p.id = l.project_id))`,
        projects: sql<{ id: string; name: string }[]>`coalesce((
          select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name) order by p.id)
          from (
            select l.project_id from permission_rules_projects l
            where l.permission_rule_id = permission_rules.id
              and exists (select 1 from active_projects p where p.id = l.project_id)
            order by l.project_id limit 8
          ) l
          join active_projects p on p.id = l.project_id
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

  findById: (id: string) =>
    db
      .select({
        ...permissionRulePublicFields,
        projectCount: sql<number>`(select count(*)::int from permission_rules_projects l
          where l.permission_rule_id = permission_rules.id and exists (select 1 from active_projects p where p.id = l.project_id))`,
        projects: sql<{ id: string; name: string }[]>`coalesce((
          select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name) order by p.id)
          from (
            select l.project_id from permission_rules_projects l
            where l.permission_rule_id = permission_rules.id
              and exists (select 1 from active_projects p where p.id = l.project_id)
            order by l.project_id limit 8
          ) l
          join active_projects p on p.id = l.project_id
        ), '[]'::jsonb)`,
      })
      .from(permissionRules)
      .where(
        and(eq(permissionRules.id, id), ne(permissionRules.id, adminRuleId)),
      )
      .then(([row]) => row),

  projects: (id: string, options?: { cursor?: string; limit?: number }) =>
    db
      .select({ id: activeProjects.id, name: activeProjects.name })
      .from(permissionsRulesProjects)
      .innerJoin(activeProjects, eq(activeProjects.id, permissionsRulesProjects.projectId))
      .where(
        and(
          eq(permissionsRulesProjects.permissionRuleId, id),
          ne(permissionsRulesProjects.permissionRuleId, adminRuleId),
          whereNotNull(gt, permissionsRulesProjects.projectId, options?.cursor),
        ),
      )
      .orderBy(asc(permissionsRulesProjects.projectId))
      .limit(cursorLimit(options?.limit)),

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

  delete: (id: string) =>
    db
      .delete(permissionRules)
      .where(
        and(eq(permissionRules.id, id), ne(permissionRules.id, adminRuleId)),
      ),

  setAdminGroup: (group: string) =>
    db
      .update(permissionRules)
      .set({ group: group.toLowerCase() })
      .where(eq(permissionRules.id, adminRuleId)),
};
