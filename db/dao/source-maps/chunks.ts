import { db } from "db";
import { sourceMapChunks } from "db/schema/source-maps";
import { and, eq, inArray, lt, sql } from "drizzle-orm";

export const sourceMapChunkDAO = {
  store: (appId: string, checksum: string, bytes: Buffer) =>
    db
      .insert(sourceMapChunks)
      .values({ appId, checksum, bytes })
      .onConflictDoUpdate({
        target: [sourceMapChunks.appId, sourceMapChunks.checksum],
        set: { createdAt: sql`now()` },
      }),

  load: (appId: string, checksums: string[]) =>
    db
      .select()
      .from(sourceMapChunks)
      .where(
        and(
          eq(sourceMapChunks.appId, appId),
          inArray(sourceMapChunks.checksum, checksums),
        ),
      )
      .then((rows) => new Map(rows.map((row) => [row.checksum, row.bytes]))),

  pruneStale: () =>
    db
      .delete(sourceMapChunks)
      .where(lt(sourceMapChunks.createdAt, sql`now() - interval '1 hour'`)),
};
