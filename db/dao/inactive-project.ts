import { and, eq, exists, inArray } from "drizzle-orm";
import { db } from "db";
import { projects } from "db/schema/project";
import { MAX_LIMIT } from "./cursor";
import type { alertChannels } from "db/schema/alerts";
import type { featureFlags, segments } from "db/schema/feature-flags";

export function deleteOfInactiveProject(
  table: typeof alertChannels | typeof featureFlags | typeof segments,
  projectId: string,
) {
  return db
    .delete(table)
    .where(
      inArray(
        table.id,
        db
          .select({ id: table.id })
          .from(table)
          .where(
            and(
              eq(table.projectId, projectId),
              exists(db.select({ id: projects.id }).from(projects).where(and(eq(projects.id, projectId), eq(projects.active, false)))),
            ),
          )
          .limit(MAX_LIMIT),
      ),
    )
    .returning({ id: table.id });
}
