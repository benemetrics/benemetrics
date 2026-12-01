import { db } from "db";
import { sourceMapTokens } from "db/schema/source-maps";
import { and, eq, getTableColumns, sql } from "drizzle-orm";
import { one } from "db/utils";

const { tokenHash, createdBy, ...tokenPublicFields } =
  getTableColumns(sourceMapTokens);

export const sourceMapTokenDAO = {
  findByApp: (appId: string) =>
    db
      .select(tokenPublicFields)
      .from(sourceMapTokens)
      .where(eq(sourceMapTokens.appId, appId))
      .then(([row]) => row),

  findByHash: (hash: string) =>
    db
      .select(tokenPublicFields)
      .from(sourceMapTokens)
      .where(eq(sourceMapTokens.tokenHash, hash))
      .then(([row]) => row),

  // Rotate (or mint) the app's token in one upsert. A read-then-create
  // races two concurrent rotations into a unique violation on app_id; the
  // conflict path makes the write authoritative.
  rotateForApp: async (appId: string, createdBy: string) => {
    const raw = `smt_${crypto.randomUUID().replaceAll("-", "")}`;
    const token = {
      appId,
      createdBy,
      tokenHash: Bun.SHA256.hash(raw, "hex"),
      tokenPrefix: raw.slice(0, 8),
    };
    return {
      ...one(
        await db
          .insert(sourceMapTokens)
          .values(token)
          .onConflictDoUpdate({
            target: [sourceMapTokens.appId],
            set: { ...token, lastUsedAt: null },
          })
          .returning(tokenPublicFields),
      ),
      token: raw,
    };
  },

  // One upload is several requests; a minute's resolution saves a write each.
  touchLastUsed: (id: string) =>
    db
      .update(sourceMapTokens)
      .set({ lastUsedAt: sql`now()` })
      .where(
        and(
          eq(sourceMapTokens.id, id),
          sql`coalesce(${sourceMapTokens.lastUsedAt}, '-infinity') < now() - interval '1 minute'`,
        ),
      ),
};
