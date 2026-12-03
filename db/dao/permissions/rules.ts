import { db, type DbConn } from "db";
import {
  permissionRulePublicFields,
  permissionRules,
  permissionsRulesProjects,
} from "db/schema/permissions";
import { desc, eq, inArray, lt, sql } from "drizzle-orm";
import { cursorLimit } from "../cursor";
import { one, whereNotNull } from "db/utils";
import { accessDAO } from "./access";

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
): Promise<Map<string, string[]>> {
  const byRule = new Map<string, string[]>();
  if (ruleIds.length === 0) return byRule;
  for (const row of await conn
    .select({
      ruleId: permissionsRulesProjects.permissionRuleId,
      projectId: permissionsRulesProjects.projectId,
    })
    .from(permissionsRulesProjects)
    .where(inArray(permissionsRulesProjects.permissionRuleId, ruleIds))) {
    const list = byRule.get(row.ruleId);
    if (list) list.push(row.projectId);
    else byRule.set(row.ruleId, [row.projectId]);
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
  create: async (input: PermissionRuleInput) => {
    const created = await db.transaction(async (tx) => {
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
    });
    await accessDAO.refresh({ groups: [created.group] });
    return created;
  },

  list: async (options?: { cursor?: string; limit?: number }) => {
    const data = await db
      .select(permissionRulePublicFields)
      .from(permissionRules)
      .where(whereNotNull(lt, permissionRules.id, options?.cursor))
      .orderBy(desc(permissionRules.id))
      .limit(cursorLimit(options?.limit));

    const projects = await projectsByRule(data.map((row) => row.id));
    return data.map((row) => ({
      ...row,
      projectIds: projects.get(row.id) ?? [],
    }));
  },

  update: async (id: string, data: Partial<PermissionRuleInput>) => {
    const updated = await db.transaction(async (tx) => {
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
        .where(eq(permissionRules.id, id))
        .returning({
          ...permissionRulePublicFields,
          oldGroup: sql<string>`old."group"`,
        });
      if (row && data.projectIds !== undefined) {
        await setProjects(id, data.projectIds, tx);
      }
      return (
        row && {
          ...row,
          projectIds:
            data.projectIds ?? (await projectsByRule([id], tx)).get(id) ?? [],
        }
      );
    });
    if (!updated) return;
    const { oldGroup, ...rule } = updated;
    await accessDAO.refresh({ groups: [...new Set([oldGroup, rule.group])] });
    return rule;
  },

  delete: async (id: string) => {
    const groups = await db.transaction(async (tx) => {
      await tx
        .delete(permissionsRulesProjects)
        .where(eq(permissionsRulesProjects.permissionRuleId, id));
      return tx
        .delete(permissionRules)
        .where(eq(permissionRules.id, id))
        .returning({ group: permissionRules.group });
    });
    await accessDAO.refresh({ groups: groups.map(({ group }) => group) });
  },
};
