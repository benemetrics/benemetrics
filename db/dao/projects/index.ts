import { db } from "db";
import {
  projects,
  type ProjectInsert,
  projectPublicFields,
} from "db/schema/project";
import { apps, appKeyFields, type AppKeys } from "db/schema/apps";
import { eq, and, desc, inArray, lt, sql } from "drizzle-orm";
import { cursorLimit } from "../cursor";
import { one, whereNotNull } from "db/utils";

type Page = { cursor?: string; limit?: number };

const inPage = (page: Page, projectIds?: string[]) =>
  and(
    projectIds && inArray(projects.id, projectIds),
    whereNotNull(lt, projects.id, page.cursor),
  );

const projectCounts = {
  flags: sql<number>`(select count(*)::int from feature_flags f where f.project_id = projects.id)`,
  openIssues: sql<{ appId: string; count: number }[]>`coalesce((
    select jsonb_agg(jsonb_build_object('appId', counted.app_id, 'count', counted.count))
    from (
      select i.app_id, count(*)::int as count
      from issues i
      join apps a on a.id = i.app_id
      where a.project_id = projects.id and i.status = 'unresolved'
      group by i.app_id
    ) counted
  ), '[]'::jsonb)`,
};

export const projectDAO = {
  create: (data: ProjectInsert) =>
    db.insert(projects).values(data).returning(projectPublicFields).then(one),

  duplicate: (
    sourceId: string,
    overrides: { name?: string; description?: string },
  ) => {
    const project = db.$with("project").as(
      db
        .insert(projects)
        .select(
          db
            .select({
              name: sql<string>`coalesce(${overrides.name ?? null}::text, left(${projects.name}, 193) || ' (copy)')`.as(
                "name",
              ),
              description:
                sql<string>`coalesce(${overrides.description ?? null}::text, ${projects.description})`.as(
                  "description",
                ),
            })
            .from(projects)
            .where(eq(projects.id, sourceId)),
        )
        .returning(projectPublicFields),
    );
    const copies = db.$with("copies").as(
      db.insert(apps).select(
        db
          .select({
            projectId: sql<string>`${project.id}`.as("project_id"),
            name: apps.name,
            platform: apps.platform,
          })
          .from(project)
          .innerJoin(apps, eq(apps.projectId, sourceId)),
      ),
    );
    return db
      .with(project, copies)
      .select()
      .from(project)
      .then(([row]) => row);
  },

  counts: (id: string) =>
    db
      .select(projectCounts)
      .from(projects)
      .where(eq(projects.id, id))
      .then(([row]) => row),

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

  list: (page: Page, projectIds?: string[]) =>
    db
      .select(projectPublicFields)
      .from(projects)
      .where(inPage(page, projectIds))
      .orderBy(desc(projects.id))
      .limit(cursorLimit(page.limit)),

  overview: (page: Page, projectIds?: string[]) =>
    db
      .select({
        ...projectPublicFields,
        ...projectCounts,
        apps: sql<{ id: string; name: string; platform: string }[]>`coalesce((
          select jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'platform', a.platform) order by a.id)
          from apps a
          where a.project_id = projects.id
        ), '[]'::jsonb)`,
      })
      .from(projects)
      .where(inPage(page, projectIds))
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
