import { db, type DbConn } from "db";
import { and, eq, gte, inArray, lt, notInArray, sql } from "drizzle-orm";
import { issuePublicFields, issues } from "db/schema/issues";
import { apps } from "db/schema/apps";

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
    conn
      .insert(issues)
      .values({
        appId: data.appId,
        fingerprint: data.fingerprint,
        firstRelease: data.firstRelease,
        lastSeen: data.receivedAt,
        createdAt: data.receivedAt,
      })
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
          ),

  findFingerprintsByStatus: (
    appId: string,
    options: { included?: string[]; excluded?: string[]; limit: number },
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
      .limit(options.limit)
      .then((rows) => rows.map(({ fingerprint }) => fingerprint)),

  countByStatus: async (
    appId: string,
    cutoff: string,
  ): Promise<Record<"unresolved" | "resolved" | "ignored", number>> => {
    const counts = { unresolved: 0, resolved: 0, ignored: 0 };
    for (const row of await db
      .select({ status: issues.status, count: sql<number>`count(*)` })
      .from(issues)
      .where(and(eq(issues.appId, appId), gte(issues.lastSeen, cutoff)))
      .groupBy(issues.status)) {
      if (row.status === "unresolved") counts.unresolved = Number(row.count);
      else if (row.status === "resolved") counts.resolved = Number(row.count);
      else if (row.status === "ignored") counts.ignored = Number(row.count);
    }
    return counts;
  },

  // Same window as `countByStatus`: issues past retention are not counted,
  // so the project page agrees with each app's issue tabs.
  countUnresolvedByProject: (projectId: string, cutoff: string) =>
    db
      .select({ appId: issues.appId, count: sql<number>`count(*)::int` })
      .from(issues)
      .innerJoin(apps, eq(apps.id, issues.appId))
      .where(
        and(
          eq(apps.projectId, projectId),
          eq(issues.status, "unresolved"),
          gte(issues.lastSeen, cutoff),
        ),
      )
      .groupBy(issues.appId),

  countNewSince: async (appId: string, since: string): Promise<number> =>
    Number(
      await db.$count(
        issues,
        and(eq(issues.appId, appId), gte(issues.createdAt, since)),
      ),
    ),

  deleteStale: async (cutoff: string): Promise<number> =>
    (
      await db
        .delete(issues)
        .where(lt(issues.lastSeen, cutoff))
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
