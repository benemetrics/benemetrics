import { db } from "db";
import { apps, appSdks } from "db/schema/apps";
import { sourceMaps } from "db/schema/source-maps";
import {
  and, desc, eq, inArray,
  or, sql,
} from "drizzle-orm";
import { MAX_LIMIT } from "../cursor";

export const sourceMapDAO = {
  /**
   * A bundle's maps, in one statement, from the SDK and active app under
   * share locks. Deactivation waits for an insert, and blocks later inserts.
   * Re-uploading the same app + release + dist + filename points the row at
   * the new body. The maps must be unique by that identity: one statement
   * cannot update a row twice.
   */
  create: (
    appId: string,
    maps: {
      release: string | null;
      dist: string | null;
      filename: string;
      debugId: string | null;
      checksum: string;
      sourcesChecksum?: string | null;
    }[],
  ) => {
    // The maps go as one JSON parameter: a bundle can exceed Postgres's
    // 65,535 bind parameters per statement. `::text` first: Bun SQL would
    // JSON-encode a string bound straight to jsonb.
    const rows = db.$with("maps").as(
      db
        .select({
          map: sql`jsonb_array_elements(${JSON.stringify(maps)}::text::jsonb)`.as("map"),
        })
        .from(appSdks)
        .where(eq(appSdks.appId, appId)),
    );
    const field = (name: string) => sql`${rows.map}->>${name}`;
    return db
      .with(rows)
      .insert(sourceMaps)
      .select(
        db
          .select({
            appId: appSdks.appId,
            release: sql<string | null>`${field("release")}`.as("release"),
            dist: sql<string | null>`${field("dist")}`.as("dist"),
            filename: sql<string>`${field("filename")}`.as("filename"),
            debugId: sql<string | null>`(${field("debugId")})::uuid`.as("debug_id"),
            checksum: sql<string>`${field("checksum")}`.as("checksum"),
            sourcesChecksum: sql<string | null>`${field("sourcesChecksum")}`.as("sources_checksum"),
          })
          .from(appSdks)
          .innerJoin(apps, and(eq(apps.id, appSdks.appId), eq(apps.active, true)))
          .crossJoin(rows)
          .where(eq(appSdks.appId, appId)),
      )
      .onConflictDoUpdate({
        target: [
          sourceMaps.appId,
          sourceMaps.release,
          sourceMaps.dist,
          sourceMaps.filename,
        ],
        set: {
          debugId: sql`excluded.debug_id`,
          checksum: sql`excluded.checksum`,
          sourcesChecksum: sql`excluded.sources_checksum`,
        },
      })
      .returning({ id: sourceMaps.id });
  },

  // An app's maps, newest first (up to 200).
  list: (appId: string) =>
    db
      .select()
      .from(sourceMaps)
      .where(eq(sourceMaps.appId, appId))
      .orderBy(desc(sourceMaps.id))
      .limit(MAX_LIMIT),

  // The maps an event's frames can use, newest first (up to 200): those of
  // its debug IDs, and the release's maps whose file (minus `.map`) has one
  // of the given basenames (symbolicateFrames passes those of every name a
  // frame can match by).
  find: (
    appId: string,
    release: string,
    debugIds: string[],
    basenames: string[],
  ) =>
    db
      .select()
      .from(sourceMaps)
      .where(
        and(
          eq(sourceMaps.appId, appId),
          or(
            inArray(sourceMaps.debugId, debugIds),
            and(
              eq(sourceMaps.release, release),
              inArray(
                sql`regexp_replace(regexp_replace(${sourceMaps.filename}, '\\.map$', ''), '^.*[\\\\/]', '')`,
                basenames,
              ),
            ),
          ),
        ),
      )
      .orderBy(desc(sourceMaps.id))
      .limit(MAX_LIMIT),

  // The app delete job: a page of a deleted app's rows (up to 1000).
  deleteByApp: (appId: string) =>
    db
      .delete(sourceMaps)
      .where(
        inArray(
          sourceMaps.id,
          db
            .select({ id: sourceMaps.id })
            .from(sourceMaps)
            .where(eq(sourceMaps.appId, appId))
            .limit(1000),
        ),
      )
      .returning({ id: sourceMaps.id }),
};
