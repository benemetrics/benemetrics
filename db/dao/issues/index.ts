import { db, type DbConn } from "db";
import { and, eq, gte, inArray, lt, notInArray, sql } from "drizzle-orm";
import { issuePublicFields, issues } from "db/schema/issues";
import { apps } from "db/schema/apps";
import { MAX_LIMIT } from "../cursor";

export const issueDAO = {
  insert: (
    data: {
      appId: string;
      fingerprint: string;
      firstRelease: string | null;
      receivedAt: string;
    },
    conn: DbConn = db,
  ) =>
    // From the app's row, under a key-share lock: an app delete waits for
    // the insert (and its job then deletes the issue), and a deleted app
    // gets no issue (undefined).
    conn
      .insert(issues)
      .select(
        conn
          .select({
            appId: apps.id,
            fingerprint: sql<string>`${data.fingerprint}`.as("fingerprint"),
            firstRelease: sql<string | null>`${data.firstRelease}`.as(
              "first_release",
            ),
            lastSeen: sql<string>`${data.receivedAt}::timestamptz`.as(
              "last_seen",
            ),
            createdAt: sql<string>`${data.receivedAt}::timestamptz`.as(
              "created_at",
            ),
          })
          .from(apps)
          .where(eq(apps.id, data.appId))
          .for("key share"),
      )
      .onConflictDoUpdate({
        target: [issues.appId, issues.fingerprint],
        set: {
          lastSeen: sql`GREATEST(${issues.lastSeen}, ${data.receivedAt})`,
        },
      })
      .returning({
        id: issues.id,
        created: sql<boolean>`xmax = 0`,
      })
      .then(([row]) => row),

  // Returns the row only when this call performed resolved -> unresolved.
  regress: (appId: string, fingerprint: string, conn: DbConn = db) =>
    conn
      .update(issues)
      .set({ status: "unresolved" })
      .where(
        and(
          eq(issues.appId, appId),
          eq(issues.fingerprint, fingerprint),
          eq(issues.status, "resolved"),
        ),
      )
      .returning({ id: issues.id })
      .then(([row]) => row),

  findById: (id: string, appId: string) =>
    db
      .select(issuePublicFields)
      .from(issues)
      .where(and(eq(issues.id, id), eq(issues.appId, appId)))
      .limit(1)
      .then(([row]) => row),

  // The issues of up to 200 fingerprints; a caller with more asks in chunks.
  // The fingerprints go as one JSON parameter: a list can exceed Postgres's
  // 65,535 bind parameters per statement. `::text` first: Bun SQL would
  // JSON-encode a string bound straight to jsonb.
  findByIdentity: (appId: string, fingerprints: string[]) =>
    fingerprints.length === 0
      ? Promise.resolve([])
      : db
          .select(issuePublicFields)
          .from(issues)
          .where(
            and(
              eq(issues.appId, appId),
              inArray(
                issues.fingerprint,
                sql`(SELECT jsonb_array_elements_text(${JSON.stringify(fingerprints)}::text::jsonb))`,
              ),
            ),
          )
          .limit(MAX_LIMIT),

  // Up to 200 of the app's fingerprints in (or out of) the statuses.
  findFingerprintsByStatus: (
    appId: string,
    options: { included?: string[]; excluded?: string[] },
  ): Promise<string[]> =>
    db
      .select({ fingerprint: issues.fingerprint })
      .from(issues)
      .where(
        and(
          eq(issues.appId, appId),
          options.included?.length
            ? inArray(issues.status, options.included)
            : undefined,
          options.excluded?.length
            ? notInArray(issues.status, options.excluded)
            : undefined,
        ),
      )
      .limit(MAX_LIMIT)
      .then((rows) => rows.map(({ fingerprint }) => fingerprint)),

  countByStatus: async (
    appId: string,
  ): Promise<Record<"unresolved" | "resolved" | "ignored", number>> => {
    const counts = { unresolved: 0, resolved: 0, ignored: 0 };
    for (const row of await db
      .select({ status: issues.status, count: sql<number>`count(*)` })
      .from(issues)
      .where(eq(issues.appId, appId))
      .groupBy(issues.status)) {
      if (row.status === "unresolved") counts.unresolved = Number(row.count);
      else if (row.status === "resolved") counts.resolved = Number(row.count);
      else if (row.status === "ignored") counts.ignored = Number(row.count);
    }
    return counts;
  },

  countNewSince: async (appId: string, since: string): Promise<number> =>
    Number(
      await db.$count(
        issues,
        and(eq(issues.appId, appId), gte(issues.createdAt, since)),
      ),
    ),

  // The retention cleanup: a page of issues last seen before the cutoff (up
  // to 1000), returning how many it deleted; the caller repeats until a
  // page comes back short.
  deleteStale: async (cutoff: string): Promise<number> =>
    (
      await db
        .delete(issues)
        .where(
          inArray(
            issues.id,
            db
              .select({ id: issues.id })
              .from(issues)
              .where(lt(issues.lastSeen, cutoff))
              .limit(1000),
          ),
        )
        .returning({ id: issues.id })
    ).length,

  update: (
    id: string,
    appId: string,
    data: { status: string; resolvedAt: string | null },
  ) =>
    db
      .update(issues)
      .set(data)
      .where(and(eq(issues.id, id), eq(issues.appId, appId)))
      .returning(issuePublicFields)
      .then(([row]) => row),
};
