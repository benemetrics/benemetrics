import { db, type DbConn } from "db";
import {
  and, count, eq, gte,
  inArray, isNotNull, lt, notInArray,
  sql,
} from "drizzle-orm";
import { issuePublicFields, issueRegressions, issues } from "db/schema/issues";
import { activeApps } from "db/schema/apps";
import type { IssueStatus } from "shared/issues";
import { MAX_LIMIT } from "../cursor";

export const issueDAO = {
  insert: async (
    appId: string,
    rows: { fingerprint: string; release: string | null; receivedAt: string }[],
    conn: DbConn = db,
  ) => {
    const items = conn.$with("items").as(
      conn
        .select({
          appId: activeApps.id,
          item: sql`jsonb_array_elements(${JSON.stringify(rows)}::text::jsonb)`.as("item"),
        })
        .from(activeApps)
        .where(eq(activeApps.id, appId)),
    );
    const fingerprintOf = sql<string>`${items.item}->>'fingerprint'`;
    const releaseOf = sql<string | null>`${items.item}->>'release'`;
    const receivedAtOf = sql<string>`(${items.item}->>'receivedAt')::timestamptz`;
    const upserted = conn.$with("upserted").as(
      conn
        .insert(issues)
        .select(
          conn
            .select({
              appId: items.appId,
              fingerprint: fingerprintOf.as("fingerprint"),
              lastSeen: receivedAtOf.as("last_seen"),
              createdAt: receivedAtOf.as("created_at"),
            })
            .from(items),
        )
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
          fingerprint: issues.fingerprint,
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
              release: releaseOf.as("release"),
            })
            .from(upserted)
            .innerJoin(items, eq(upserted.fingerprint, fingerprintOf))
            .where(and(upserted.regressed, isNotNull(releaseOf))),
        )
        .onConflictDoNothing()
        .returning({ issueId: issueRegressions.issueId }),
    );
    return conn.with(items, upserted, recorded).select().from(upserted);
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
                db
                  .select({ fingerprint: sql<string>`jsonb_array_elements_text(${JSON.stringify(fingerprints)}::text::jsonb)` })
                  .from(activeApps)
                  .where(eq(activeApps.id, appId)),
              ),
            ),
          )
          .limit(MAX_LIMIT),

  findReleaseStates: async (appId: string, fingerprints: string[]) => {
    const states = [];
    for (let at = 0; at < fingerprints.length; at += MAX_LIMIT) {
      states.push(
        ...(await db
          .select({
            fingerprint: issues.fingerprint,
            status: issues.status,
            regressedReleases: sql<string[]>`array(${db
              .select({ release: issueRegressions.release })
              .from(issueRegressions)
              .where(eq(issueRegressions.issueId, issues.id))})`,
          })
          .from(issues)
          .where(
            and(
              eq(issues.appId, appId),
              inArray(issues.fingerprint, fingerprints.slice(at, at + MAX_LIMIT)),
            ),
          )
          .limit(MAX_LIMIT)),
      );
    }
    return states;
  },

  findFingerprintsByStatus: (
    appId: string,
    options: { included?: IssueStatus[]; excluded?: IssueStatus[] },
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
      .select({ status: issues.status, count: count() })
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
    data: { status: IssueStatus; resolvedAt: string | null },
  ) =>
    db
      .update(issues)
      .set(data)
      .where(and(eq(issues.id, id), eq(issues.appId, appId)))
      .returning(issuePublicFields)
      .then(([row]) => row),
};
