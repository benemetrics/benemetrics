import { db } from "db";
import { sourceMaps } from "db/schema/source-maps";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { MAX_LIMIT } from "../cursor";

export const sourceMapDAO = {
  /**
   * A bundle's maps, in one statement, from the app's SDK row under a
   * key-share lock: an app delete waits for the insert (and its job then
   * deletes the rows), and a deleted app gets none (no row returned).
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
    }[],
  ) =>
    db
      .insert(sourceMaps)
      .select(
        db
          .select({
            appId: sql<string>`s.app_id`.as("app_id"),
            release: sql<string | null>`m.release`.as("release"),
            dist: sql<string | null>`m.dist`.as("dist"),
            filename: sql<string>`m.filename`.as("filename"),
            debugId: sql<string | null>`m.debug_id`.as("debug_id"),
            checksum: sql<string>`m.checksum`.as("checksum"),
          })
          // The maps go as one JSON parameter: a bundle can exceed Postgres's
          // 65,535 bind parameters per statement. `::text` first: Bun SQL
          // would JSON-encode a string bound straight to jsonb.
          .from(
            sql`app_sdks s
              cross join jsonb_to_recordset(${JSON.stringify(
                maps.map(({ debugId, ...map }) => ({
                  ...map,
                  debug_id: debugId,
                })),
              )}::text::jsonb)
                as m(release text, dist text, filename text, debug_id uuid, checksum text)
              where s.app_id = ${appId}
              for key share of s`,
          ),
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
        },
      })
      .returning({ id: sourceMaps.id }),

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
