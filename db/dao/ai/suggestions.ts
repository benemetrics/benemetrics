import { db } from "db";
import { and, eq, gte, inArray, isNull, ne, notExists, sql } from "drizzle-orm";
import { appAiSettings, issueSuggestions } from "db/schema/ai";
import { issues } from "db/schema/issues";
import { jobs } from "db/schema/jobs";
import type { IssueSuggest } from "backend/protocol/issue-suggest";
import type { JobName } from "backend/protocol/jobs";

const midnight = sql`(date_trunc('day', now() at time zone 'utc') at time zone 'utc')`;

export const issueSuggestionDAO = {
  find: (issueId: string, appId: string) =>
    db
      .select({
        text: issueSuggestions.text,
        model: issueSuggestions.model,
        createdAt: issueSuggestions.createdAt,
      })
      .from(issueSuggestions)
      .innerJoin(issues, eq(issues.id, issueSuggestions.issueId))
      .where(and(eq(issueSuggestions.issueId, issueId), eq(issues.appId, appId)))
      .then(([row]) => row),

  claim: (
    issueId: string,
    appId: string,
  ): Promise<{ found: boolean; claimed: boolean }> =>
    db.transaction(async (tx) => {
      await tx
        .select({ appId: appAiSettings.appId })
        .from(appAiSettings)
        .where(eq(appAiSettings.appId, appId))
        .for("update");
      const used = tx.$with("used").as(
        tx
          .select({ n: sql<number>`count(*)::int`.as("n") })
          .from(issueSuggestions)
          .innerJoin(issues, eq(issues.id, issueSuggestions.issueId))
          .where(
            and(
              eq(issues.appId, appId),
              gte(issueSuggestions.createdAt, midnight),
              ne(issueSuggestions.issueId, issueId),
            ),
          ),
      );
      const target = tx.$with("target").as(
        tx
          .select({
            id: sql<string>`${issues.id}`.as("id"),
            allowed:
              sql<boolean>`(${appAiSettings.dailyLimit} is null or ${used.n} < ${appAiSettings.dailyLimit})`.as(
                "allowed",
              ),
          })
          .from(issues)
          .leftJoin(appAiSettings, eq(appAiSettings.appId, issues.appId))
          .crossJoin(used)
          .where(and(eq(issues.id, issueId), eq(issues.appId, appId))),
      );
      const claimed = tx.$with("claimed").as(
        tx
          .insert(issueSuggestions)
          .select(
            tx
              .select({
                issueId: sql<string>`${target.id}`.as("issue_id"),
                text: sql<string | null>`null::text`.as("text"),
                model: sql<string | null>`null::text`.as("model"),
                createdAt: sql<string>`now()`.as("created_at"),
              })
              .from(target)
              .where(sql`${target.allowed}`),
          )
          .onConflictDoUpdate({
            target: issueSuggestions.issueId,
            set: { text: null, model: null, createdAt: sql`now()` },
          })
          .returning({
            issueId: sql<string>`${issueSuggestions.issueId}`.as("issue_id"),
          }),
      );
      const queued = tx.$with("queued").as(
        tx.insert(jobs).select(
          tx
            .select({
              name: sql<JobName>`'issue.suggest'`.as("name"),
              payload: sql<IssueSuggest>`jsonb_build_object('appId', ${appId}::uuid, 'issueId', ${claimed.issueId})`.as(
                "payload",
              ),
            })
            .from(claimed),
        ),
      );
      const [row] = await tx
        .with(used, target, claimed, queued)
        .select({ claimed: sql<boolean>`${claimed.issueId} is not null` })
        .from(target)
        .leftJoin(claimed, sql`true`);
      return { found: row !== undefined, claimed: row?.claimed ?? false };
    }),

  claimAuto: (appId: string, fingerprints: string[]): Promise<number> =>
    db.transaction(async (tx) => {
      const [settings] = await tx
        .select({
          dailyLimit: appAiSettings.dailyLimit,
          autoMinRate: appAiSettings.autoMinRate,
        })
        .from(appAiSettings)
        .where(eq(appAiSettings.appId, appId))
        .for("update");
      if (
        !settings ||
        settings.dailyLimit === null ||
        settings.autoMinRate === null ||
        fingerprints.length === 0
      )
        return 0;
      const used = tx.$with("used").as(
        tx
          .select({ n: sql<number>`count(*)::int`.as("n") })
          .from(issueSuggestions)
          .innerJoin(issues, eq(issues.id, issueSuggestions.issueId))
          .where(
            and(eq(issues.appId, appId), gte(issueSuggestions.createdAt, midnight)),
          ),
      );
      const listed = sql`(select jsonb_array_elements_text(${JSON.stringify(fingerprints)}::text::jsonb))`;
      const candidates = tx.$with("candidates").as(
        tx
          .select({
            id: sql<string>`${issues.id}`.as("id"),
            rank: sql<number>`row_number() over (order by array_position(array${listed}, ${issues.fingerprint}))`.as(
              "rank",
            ),
          })
          .from(issues)
          .where(
            and(
              eq(issues.appId, appId),
              eq(issues.status, "unresolved"),
              inArray(issues.fingerprint, listed),
              notExists(
                tx
                  .select({ one: sql`1` })
                  .from(issueSuggestions)
                  .where(eq(issueSuggestions.issueId, issues.id)),
              ),
            ),
          ),
      );
      const claimed = tx.$with("claimed").as(
        tx
          .insert(issueSuggestions)
          .select(
            tx
              .select({
                issueId: sql<string>`${candidates.id}`.as("issue_id"),
                text: sql<string | null>`null::text`.as("text"),
                model: sql<string | null>`null::text`.as("model"),
                createdAt: sql<string>`now()`.as("created_at"),
              })
              .from(candidates)
              .where(
                sql`${candidates.rank} <= greatest(${settings.dailyLimit}::integer - (select n from used), 0)`,
              ),
          )
          .returning({
            issueId: sql<string>`${issueSuggestions.issueId}`.as("issue_id"),
          }),
      );
      const queued = tx.$with("queued").as(
        tx.insert(jobs).select(
          tx
            .select({
              name: sql<JobName>`'issue.suggest'`.as("name"),
              payload: sql<IssueSuggest>`jsonb_build_object('appId', ${appId}::uuid, 'issueId', ${claimed.issueId})`.as(
                "payload",
              ),
            })
            .from(claimed),
        ),
      );
      const [row] = await tx
        .with(used, candidates, claimed, queued)
        .select({ n: sql<number>`count(*)::int` })
        .from(claimed);
      return row!.n;
    }),

  fill: (issueId: string, text: string, model: string): Promise<void> =>
    db
      .update(issueSuggestions)
      .set({ text, model })
      .where(
        and(eq(issueSuggestions.issueId, issueId), isNull(issueSuggestions.text)),
      )
      .then(() => undefined),

  drop: (issueId: string): Promise<void> =>
    db
      .delete(issueSuggestions)
      .where(
        and(eq(issueSuggestions.issueId, issueId), isNull(issueSuggestions.text)),
      )
      .then(() => undefined),
};
