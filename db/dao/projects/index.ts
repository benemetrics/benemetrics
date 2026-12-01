import { db, type DbConn } from "db";
import {
  projects,
  type ProjectInsert,
  projectPublicFields,
} from "db/schema/project";
import { apps, appPublicFields } from "db/schema/apps";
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
      return project;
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

  list: (page: { cursor?: string; limit?: number }, projectIds: string[]) =>
    db
      .select(projectPublicFields)
      .from(projects)
      .where(
        and(
          inArray(projects.id, projectIds),
          whereNotNull(lt, projects.id, page.cursor),
        ),
      )
      .orderBy(desc(projects.id))
      .limit(cursorLimit(page.limit)),

  delete: (id: string) => db.delete(projects).where(eq(projects.id, id)),

  // Unpaginated on purpose: only the key column, to clear per-app caches.
  appKeys: (id: string) =>
    db
      .select({ id: apps.id, publicKey: appPublicFields.publicKey })
      .from(apps)
      .where(eq(apps.projectId, id)),
};
