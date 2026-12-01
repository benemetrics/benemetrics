import { db } from "db";
import { sourceMaps, type SourceMapInsert } from "db/schema/source-maps";
import { and, desc, eq, getTableColumns, inArray, or, sql } from "drizzle-orm";

const { mapJson, ...meta } = getTableColumns(sourceMaps);

export const sourceMapDAO = {
  create: (data: SourceMapInsert) =>
    db
      .insert(sourceMaps)
      .values(data)
      // Re-uploading the same app + release + dist + filename updates it in
      // place. `updatedAt` is the cache version, so it must move even though
      // `$onUpdate` does not run for an upsert.
      .onConflictDoUpdate({
        target: [
          sourceMaps.appId,
          sourceMaps.release,
          sourceMaps.dist,
          sourceMaps.filename,
        ],
        set: { ...data, updatedAt: sql`now()` },
      }),

  find: (appId: string, release: string, debugIds: Iterable<string>) =>
    db
      .select(meta)
      .from(sourceMaps)
      .where(
        and(
          eq(sourceMaps.appId, appId),
          or(
            eq(sourceMaps.release, release),
            inArray(sourceMaps.debugId, [...debugIds]),
          ),
        ),
      )
      .orderBy(desc(sourceMaps.id)),

  findBody: (id: string) =>
    db
      .select({ mapJson: sourceMaps.mapJson })
      .from(sourceMaps)
      .where(eq(sourceMaps.id, id))
      .then(([row]) => row?.mapJson),
};
