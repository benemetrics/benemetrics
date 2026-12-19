import { db } from "db";
import { and, eq, exists, gte, inArray, isNull, ne, notExists, sql } from "drizzle-orm";
import { appAiSettings, issueSuggestions } from "db/schema/ai";
import { activeApps } from "db/schema/apps";
import { issues } from "db/schema/issues";
import { jobs } from "db/schema/jobs";
import type { IssueSuggest } from "backend/protocol/issue-suggest";
import type { JobName } from "backend/protocol/jobs";

const midnight = sql`(date_trunc('day', statement_timestamp() at time zone 'utc') at time zone 'utc')`;

type SuggestionClaim = { id: string; attempts: number };

function pendingClaim(issueId: string, job: SuggestionClaim) {
  return and(
    eq(issueSuggestions.issueId, issueId),
    eq(issueSuggestions.generationId, job.id),
    isNull(issueSuggestions.text),
    eq(issueSuggestions.failed, false),
    exists(
      db.select({ id: jobs.id }).from(jobs)
        .where(and(eq(jobs.id, job.id), eq(jobs.attempts, job.attempts)))
        .for("update"),
    ),
  );
}

export const issueSuggestionDAO = {
  find: (issueId: string, appId: string, generationId?: string) =>
    db
      .select({
        text: issueSuggestions.text,
        model: issueSuggestions.model,
        createdAt: issueSuggestions.createdAt,
      })
      .from(issueSuggestions)
      .innerJoin(issues, eq(issues.id, issueSuggestions.issueId))
      .where(and(
        eq(issueSuggestions.issueId, issueId),
        eq(issues.appId, appId),
        eq(issueSuggestions.failed, false),
        generationId ? eq(issueSuggestions.generationId, generationId) : undefined,
      ))
      .then(([row]) => row),

  claim: (
    issueId: string,
    appId: string,
  ): Promise<{ found: boolean; claimed: boolean }> =>
    db.transaction(async (tx) => {
      // Take the app lock before the count so the next statement sees
      // any claims committed by the previous lock holder.
      const [app] = await tx
        .select({ id: activeApps.id })
        .from(activeApps)
        .where(eq(activeApps.id, appId))
        .for("no key update");
      if (!app) return { found: false, claimed: false };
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
              sql<boolean>`(${appAiSettings.dailyLimit} is null or ${used.n} < ${appAiSettings.dailyLimit} or (${issueSuggestions.issueId} is not null and ${issueSuggestions.text} is null and not ${issueSuggestions.failed}))`.as(
                "allowed",
              ),
          })
          .from(issues)
          .leftJoin(appAiSettings, eq(appAiSettings.appId, issues.appId))
          .leftJoin(issueSuggestions, eq(issueSuggestions.issueId, issues.id))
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
                createdAt: sql<string>`statement_timestamp()`.as("created_at"),
              })
              .from(target)
              .where(sql`${target.allowed}`),
          )
          .onConflictDoUpdate({
            target: issueSuggestions.issueId,
            set: {
              text: null, model: null, failed: false,
              generationId: sql`uuidv7()`, createdAt: sql`statement_timestamp()`,
            },
            setWhere: sql`${issueSuggestions.text} is not null or ${issueSuggestions.failed}`,
          })
          .returning({
            issueId: sql<string>`${issueSuggestions.issueId}`.as("issue_id"),
            generationId: sql<string>`${issueSuggestions.generationId}`.as("generation_id"),
          }),
      );
      const queued = tx.$with("queued").as(
        tx.insert(jobs).select(
          tx
            .select({
              id: sql<string>`${claimed.generationId}`.as("id"),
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
        .select({ claimed: target.allowed })
        .from(target);
      return { found: row !== undefined, claimed: row?.claimed ?? false };
    }),

  claimAuto: (appId: string, minRate: number, fingerprints: string[]): Promise<number> =>
    db.transaction(async (tx) => {
      if (fingerprints.length === 0) return 0;
      const [app] = await tx
        .select({ id: activeApps.id })
        .from(activeApps)
        .where(eq(activeApps.id, appId))
        .for("no key update");
      if (!app) return 0;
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
                createdAt: sql<string>`statement_timestamp()`.as("created_at"),
              })
              .from(candidates)
              .where(
                sql`${candidates.rank} <= (
                  select greatest(${appAiSettings.dailyLimit} - (select n from used), 0)
                    from ${appAiSettings}
                   where ${appAiSettings.appId} = ${appId}::uuid
                     and ${appAiSettings.autoMinRate} = ${minRate}::real
                )`,
              ),
          )
          .onConflictDoNothing()
          .returning({
            issueId: sql<string>`${issueSuggestions.issueId}`.as("issue_id"),
            generationId: sql<string>`${issueSuggestions.generationId}`.as("generation_id"),
          }),
      );
      const queued = tx.$with("queued").as(
        tx.insert(jobs).select(
          tx
            .select({
              id: sql<string>`${claimed.generationId}`.as("id"),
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

  fill: (issueId: string, text: string, model: string, job: SuggestionClaim): Promise<void> =>
    db.update(issueSuggestions)
      .set({ text, model })
      .where(pendingClaim(issueId, job))
      .then(() => undefined),

  fail: (issueId: string, job: SuggestionClaim): Promise<void> =>
    db.update(issueSuggestions)
      .set({ failed: true })
      .where(pendingClaim(issueId, job))
      .then(() => undefined),
};
