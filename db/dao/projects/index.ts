import { db, type DbConn } from "db";
import {
  projects,
  type ProjectInsert,
  projectPublicFields,
} from "db/schema/project";
import { apps, appKeyFields, type AppKeys } from "db/schema/apps";
import { eq, and, desc, inArray, lt, sql } from "drizzle-orm";
import { cursorLimit } from "../cursor";
import { one, whereNotNull } from "db/utils";

export const projectDAO = {
  create: (data: ProjectInsert, conn: DbConn = db) =>
    conn.insert(projects).values(data).returning(projectPublicFields).then(one),

  duplicate: (
    sourceId: string,
    overrides: { name?: string; description?: string },
  ) =>
    db.transaction(async (tx) => {
      const [source] = await tx
        .select(projectPublicFields)
        .from(projects)
        .where(eq(projects.id, sourceId));
      if (!source) return;
      const project = await projectDAO.create(
        {
          name: overrides.name ?? `${source.name} (copy)`,
          description: overrides.description ?? source.description,
        },
        tx,
      );
      // Only names and platforms: by design a duplicate's apps start
      // unconfigured (no log or scrape setup) with new keys.
      await tx.insert(apps).select(
        tx
          .select({
            projectId: sql`${project.id}::uuid`.as("project_id"),
            name: apps.name,
            platform: apps.platform,
          })
          .from(apps)
          .where(eq(apps.projectId, sourceId)),
      );
      return { project };
    }),

  findById: (id: string) =>
    db
      .select(projectPublicFields)
      .from(projects)
      .where(eq(projects.id, id))
      .limit(1)
      .then(([row]) => row),

  update: (
    id: string,
    data: Partial<Pick<ProjectInsert, "name" | "description">>,
  ) =>
    db
      .update(projects)
      .set(data)
      .where(eq(projects.id, id))
      .returning(projectPublicFields)
      .then(([row]) => row),

  list: (page: { cursor?: string; limit?: number }, projectIds?: string[]) =>
    db
      .select(projectPublicFields)
      .from(projects)
      .where(
        and(
          projectIds && inArray(projects.id, projectIds),
          whereNotNull(lt, projects.id, page.cursor),
        ),
      )
      .orderBy(desc(projects.id))
      .limit(cursorLimit(page.limit)),

  delete: async (
    id: string,
    beforeCommit: (gone: AppKeys[]) => unknown = () => {},
  ) => {
    return db.transaction(async (tx) => {
      // Locked first, so no app can be added between the two deletes.
      await tx
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.id, id))
        .for("update");
      const gone = await tx
        .delete(apps)
        .where(eq(apps.projectId, id))
        .returning(appKeyFields);
      await tx.delete(projects).where(eq(projects.id, id));
      await beforeCommit(gone);
      return gone;
    });
  },
};
