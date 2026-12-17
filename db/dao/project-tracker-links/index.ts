import { db } from "db";
import { connections, projectTrackerLinks } from "db/schema/connections";
import { activeProjects } from "db/schema/project";
import { eq, sql } from "drizzle-orm";

export const projectTrackerLinkDAO = {
  get: (projectId: string) =>
    db
      .select({ externalId: projectTrackerLinks.externalId, externalKey: projectTrackerLinks.externalKey })
      .from(projectTrackerLinks)
      .where(eq(projectTrackerLinks.projectId, projectId))
      .then(([row]) => row),

  put: (projectId: string, data: { externalId: string; externalKey: string }) =>
    db
      .insert(projectTrackerLinks)
      .select(
        db
          .select({
            projectId: activeProjects.id,
            connectionId: connections.id,
            externalId: sql<string>`${data.externalId}`.as("external_id"),
            externalKey: sql<string>`${data.externalKey}`.as("external_key"),
          })
          .from(connections)
          .crossJoin(activeProjects)
          .where(eq(activeProjects.id, projectId))
          .limit(1),
      )
      .onConflictDoUpdate({
        target: projectTrackerLinks.projectId,
        set: {
          connectionId: sql`excluded.connection_id`,
          externalId: sql`excluded.external_id`,
          externalKey: sql`excluded.external_key`,
        },
      })
      .returning({ externalId: projectTrackerLinks.externalId, externalKey: projectTrackerLinks.externalKey })
      .then(([row]) => row),

  delete: async (projectId: string) => {
    await db.delete(projectTrackerLinks).where(eq(projectTrackerLinks.projectId, projectId));
  },
};
