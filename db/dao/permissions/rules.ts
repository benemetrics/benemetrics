import { db, type DbConn } from "db";
import { projects } from "db/schema/project";
import {
  adminRuleId,
  permissionRulePublicFields,
  permissionRules,
  permissionsRulesProjects,
} from "db/schema/permissions";
import { and, desc, eq, inArray, lt, ne } from "drizzle-orm";
import { cursorLimit } from "../cursor";
import { one, whereNotNull } from "db/utils";

interface PermissionRuleInput {
  name: string;
  group: string;
  projectIds?: string[];
  isEnabled?: boolean;
  canWrite?: boolean;
}

async function projectsByRule(
  ruleIds: string[],
  conn: DbConn = db,
): Promise<Map<string, { id: string; name: string }[]>> {
  const byRule = new Map<string, { id: string; name: string }[]>();
  if (ruleIds.length === 0) return byRule;
  for (const row of await conn
    .select({
      ruleId: permissionsRulesProjects.permissionRuleId,
      project: { id: projects.id, name: projects.name },
    })
    .from(permissionsRulesProjects)
    .innerJoin(projects, eq(projects.id, permissionsRulesProjects.projectId))
    .where(inArray(permissionsRulesProjects.permissionRuleId, ruleIds))) {
    const list = byRule.get(row.ruleId);
    if (list) list.push(row.project);
    else byRule.set(row.ruleId, [row.project]);
  }
  return byRule;
}

async function setProjects(
  ruleId: string,
  projectIds: string[],
  conn: DbConn = db,
): Promise<void> {
  await conn
    .delete(permissionsRulesProjects)
    .where(eq(permissionsRulesProjects.permissionRuleId, ruleId));
  if (projectIds.length === 0) return;
  await conn
    .insert(permissionsRulesProjects)
    .values(
      projectIds.map((projectId) => ({ permissionRuleId: ruleId, projectId })),
    );
}

export const permissionRuleDAO = {
  create: async (input: PermissionRuleInput) =>
    db.transaction(async (tx) => {
      const row = one(
        await tx
          .insert(permissionRules)
          .values({
            name: input.name,
            group: input.group.toLowerCase(),
            isEnabled: input.isEnabled ?? false,
            canWrite: input.canWrite ?? false,
          })
          .returning(permissionRulePublicFields),
      );
      const projectIds = input.projectIds ?? [];
      await setProjects(row.id, projectIds, tx);
      return { ...row, projectIds };
    }),

  list: async (options?: { cursor?: string; limit?: number }) => {
    const data = await db
      .select(permissionRulePublicFields)
      .from(permissionRules)
      .where(
        and(
          ne(permissionRules.id, adminRuleId),
          whereNotNull(lt, permissionRules.id, options?.cursor),
        ),
      )
      .orderBy(desc(permissionRules.id))
      .limit(cursorLimit(options?.limit));

    const linked = await projectsByRule(data.map((row) => row.id));
    return data.map((row) => ({
      ...row,
      projects: linked.get(row.id) ?? [],
    }));
  },

  update: async (id: string, data: Partial<PermissionRuleInput>) =>
    db.transaction(async (tx) => {
      const [row] = await tx
        .update(permissionRules)
        .set({
          ...(data.name !== undefined ? { name: data.name } : {}),
          ...(data.group !== undefined
            ? { group: data.group.toLowerCase() }
            : {}),
          ...(data.isEnabled !== undefined
            ? { isEnabled: data.isEnabled }
            : {}),
          ...(data.canWrite !== undefined ? { canWrite: data.canWrite } : {}),
          updatedAt: new Date().toISOString(),
        })
        .where(
          and(eq(permissionRules.id, id), ne(permissionRules.id, adminRuleId)),
        )
        .returning(permissionRulePublicFields);
      if (row && data.projectIds !== undefined) {
        await setProjects(id, data.projectIds, tx);
      }
      return (
        row && {
          ...row,
          projectIds:
            data.projectIds ??
            ((await projectsByRule([id], tx)).get(id) ?? []).map(
              ({ id }) => id,
            ),
        }
      );
    }),

  delete: async (id: string) =>
    db.transaction(async (tx) => {
      await tx
        .delete(permissionsRulesProjects)
        .where(
          and(
            eq(permissionsRulesProjects.permissionRuleId, id),
            ne(permissionsRulesProjects.permissionRuleId, adminRuleId),
          ),
        );
      await tx
        .delete(permissionRules)
        .where(
          and(eq(permissionRules.id, id), ne(permissionRules.id, adminRuleId)),
        );
    }),

  // The admin rule follows OIDC_ADMIN_GROUP; the server sets it on start.
  setAdminGroup: (group: string) =>
    db
      .update(permissionRules)
      .set({ group: group.toLowerCase() })
      .where(eq(permissionRules.id, adminRuleId)),
};
