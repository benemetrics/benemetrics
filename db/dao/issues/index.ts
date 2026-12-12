import { db, type DbConn } from "db";
import { and, eq, gte, inArray, lt, notInArray, sql } from "drizzle-orm";
import {
  issuePublicFields,
  issueRegressions,
  issues,
} from "db/schema/issues";
import { activeApps } from "db/schema/apps";
import { MAX_LIMIT } from "../cursor";

export const issueDAO = {
  // Records one occurrence in a single statement. createdAt is the first
  // occurrence's receive time and never changes. An occurrence received after
  // the issue was resolved reopens it, clearing resolvedAt as a manual
  // unresolve does, and records the event's release in issue_regressions
  // (once per release); an older one processed late does not reopen it.
  // `regressed` is true only when this call reopened the issue.
  insert: (
    data: {
      appId: string;
      fingerprint: string;
      release: string | null;
      receivedAt: string;
    },
    conn: DbConn = db,
  ) => {
    const upserted = conn.$with("upserted").as(
      conn
        .insert(issues)
        .select(conn.select({
          appId: activeApps.id,
          fingerprint: sql<string>`${data.fingerprint}`.as("fingerprint"),
          lastSeen: sql<string>`${data.receivedAt}::timestamptz`.as("last_seen"),
          createdAt: sql<string>`${data.receivedAt}::timestamptz`.as("created_at"),
        }).from(activeApps).where(eq(activeApps.id, data.appId)).for("share"))
        .onConflictDoUpdate({
          target: [issues.appId, issues.fingerprint],
          set: {
            lastSeen: sql`GREATEST(${issues.lastSeen}, excluded.last_seen)`,
            status: sql`CASE WHEN ${issues.status} = 'resolved' AND ${issues.resolvedAt} < excluded.last_seen THEN 'unresolved' ELSE ${issues.status} END`,
            resolvedAt: sql`CASE WHEN ${issues.status} = 'resolved' AND ${issues.resolvedAt} < excluded.last_seen THEN NULL ELSE ${issues.resolvedAt} END`,
          },
        })
        .returning({
          id: issues.id,
          created: sql<boolean>`xmax = 0`.as("created"),
          regressed: sql<boolean>`COALESCE(old.status = 'resolved' AND new.status = 'unresolved', false)`.as(
            "regressed",
          ),
        }),
    );
    const recorded = conn.$with("recorded").as(
      conn
        .insert(issueRegressions)
        .select(
          conn
            .select({
              issueId: upserted.id,
              release: sql`${data.release}::text`.as("release"),
            })
            .from(upserted)
            .where(
              and(upserted.regressed, sql`${data.release}::text IS NOT NULL`),
            ),
        )
        .onConflictDoNothing()
        .returning({ issueId: issueRegressions.issueId }),
    );
    return conn
      .with(upserted, recorded)
      .select()
      .from(upserted)
      .then(([row]) => row);
  },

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

  // The issue state the releases page summarizes, with every release the
  // issue regressed in. Fingerprints go as one JSON parameter, as above.
  findReleaseStates: (appId: string, fingerprints: string[]) =>
    fingerprints.length === 0
      ? Promise.resolve([])
      : db
          .select({
            fingerprint: issues.fingerprint,
            status: issues.status,
            regressedReleases: sql<string[]>`ARRAY(
              SELECT ${issueRegressions.release} FROM ${issueRegressions}
               WHERE ${issueRegressions.issueId} = ${issues.id})`,
          })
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
