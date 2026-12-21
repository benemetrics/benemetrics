import { db } from "db";
import { and, count, eq, exists, gt, gte, inArray, isNotNull, isNull, lt, lte, not, notExists, or, sql } from "drizzle-orm";
import type { SuggestionRef } from "shared/ai";
import { aiConnection, appAiSettings, issueSuggestions } from "db/schema/ai";
import { activeApps } from "db/schema/apps";
import { issues } from "db/schema/issues";
import { jobs } from "db/schema/jobs";
import { activeProjects } from "db/schema/project";
import { appScope } from "../permissions/scope";

type ClaimStatus = 202 | 403 | 404 | 429 | 503;
type ClaimUser = { id: string; groups: ReadonlySet<string> };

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
        refs: issueSuggestions.refs,
        commit: issueSuggestions.commit,
        error: issueSuggestions.error,
        failed: issueSuggestions.failed,
        createdAt: issueSuggestions.createdAt,
        generationId: issueSuggestions.generationId,
      })
      .from(issueSuggestions)
      .innerJoin(issues, eq(issues.id, issueSuggestions.issueId))
      .where(and(
        eq(issueSuggestions.issueId, issueId),
        eq(issues.appId, appId),
        generationId ? eq(issueSuggestions.generationId, generationId) : undefined,
      ))
      .then(([row]) => row),

  /**
   * Queues a suggestion for the issue in one statement: the user's scope, the
   * issue, today's quota and the job commit together. A new or regenerated
   * suggestion takes one of the day's suggestions; retrying a failed one, which
   * already took its own, and a request for one that is pending take none.
   */
  claim: async (issueId: string, appId: string, user: ClaimUser): Promise<ClaimStatus> => {
    const today = new Date().toISOString().slice(0, 10);
    const used = sql<number>`case when ${appAiSettings.quotaDay} = ${today} then ${appAiSettings.quotaUsed} else 0 end`;
    const scope = db.$with("scope").as(appScope(user.id, [...user.groups], appId));
    const target = db.$with("target").as(
      db
        .select({
          id: issues.id,
          pending: and(isNotNull(issueSuggestions.issueId), isNull(issueSuggestions.text), eq(issueSuggestions.failed, false))!.as("pending"),
          charged: or(isNull(issueSuggestions.issueId), eq(issueSuggestions.failed, false))!.as("charged"),
        })
        .from(issues)
        .leftJoin(issueSuggestions, eq(issueSuggestions.issueId, issues.id))
        .where(and(eq(issues.appId, appId), eq(issues.id, issueId))),
    );
    const candidate = db.$with("candidate").as(
      db
        .select({ id: target.id, charged: target.charged })
        .from(target)
        .where(
          and(
            eq(target.pending, false),
            exists(db.select({ id: aiConnection.id }).from(aiConnection)),
            exists(db.select({ projectId: scope.projectId }).from(scope).where(eq(scope.writable, true))),
          ),
        ),
    );
    const reached = exists(
      db
        .select({ appId: appAiSettings.appId })
        .from(appAiSettings)
        .where(and(eq(appAiSettings.appId, appId), isNotNull(appAiSettings.dailyLimit), gte(used, appAiSettings.dailyLimit))),
    );
    const claimed = db.$with("claimed").as(
      db
        .insert(issueSuggestions)
        .select(
          db
            .select({ issueId: candidate.id })
            .from(candidate)
            .where(or(eq(candidate.charged, false), not(reached))),
        )
        .onConflictDoUpdate({
          target: issueSuggestions.issueId,
          set: {
            text: null,
            model: null,
            refs: null,
            commit: null,
            error: null,
            failed: false,
            generationId: sql`uuidv7()`,
            createdAt: sql`now()`,
          },
          setWhere: or(isNotNull(issueSuggestions.text), eq(issueSuggestions.failed, true)),
        })
        .returning({ issueId: issueSuggestions.issueId, generationId: issueSuggestions.generationId }),
    );
    const quota = db.$with("quota").as(
      db
        .insert(appAiSettings)
        .select(
          db
            .select({
              appId: sql<string>`${appId}::uuid`.as("app_id"),
              quotaDay: sql<string>`${today}::date`.as("quota_day"),
              quotaUsed: sql<number>`1`.as("quota_used"),
            })
            .from(candidate)
            .where(and(eq(candidate.charged, true), exists(db.select({ issueId: claimed.issueId }).from(claimed)))),
        )
        .onConflictDoUpdate({
          target: appAiSettings.appId,
          set: { quotaDay: today, quotaUsed: sql`${used} + 1` },
        })
        .returning({ appId: appAiSettings.appId }),
    );
    const queued = db.$with("queued").as(
      db
        .insert(jobs)
        .select(
          db
            .select({
              id: claimed.generationId,
              name: sql<"issue.suggest">`${"issue.suggest"}::text`.as("name"),
              payload: sql<{ appId: string; issueId: string; requestedBy: string }>`jsonb_build_object('appId', ${appId}::text, 'issueId', ${claimed.issueId}, 'requestedBy', ${user.id}::text)`.as("payload"),
            })
            .from(claimed),
        )
        .returning({ id: jobs.id }),
    );
    const [facts] = await db
      .with(scope, target, candidate, claimed, quota, queued)
      .select({
        scoped: sql<boolean>`${exists(db.select({ projectId: scope.projectId }).from(scope))}`,
        writable: sql<boolean>`${exists(db.select({ projectId: scope.projectId }).from(scope).where(eq(scope.writable, true)))}`,
        connected: sql<boolean>`${exists(db.select({ id: aiConnection.id }).from(aiConnection))}`,
        found: sql<boolean>`${exists(db.select({ id: target.id }).from(target))}`,
        pending: sql<boolean>`${exists(db.select({ id: target.id }).from(target).where(eq(target.pending, true)))}`,
        claimed: sql<boolean>`${exists(db.select({ issueId: claimed.issueId }).from(claimed))}`,
        queueable: sql<boolean>`${exists(
          db
            .select({ id: candidate.id })
            .from(candidate)
            .where(or(eq(candidate.charged, false), not(reached))),
        )}`,
      })
      .from(activeApps)
      .where(eq(activeApps.id, appId));
    if (!facts?.scoped) return 404;
    if (!facts.writable) return 403;
    if (!facts.connected) return 503;
    if (!facts.found) return 404;
    return facts.pending || facts.claimed || facts.queueable ? 202 : 429;
  },

  /**
   * Queues suggestions for the eligible issues among `fingerprints`, in that
   * order, up to what is left of today's limit, and answers how many. The
   * rate must still be the app's own: candidates chosen under an old one are
   * dropped.
   */
  claimAuto: async (appId: string, minRate: number, fingerprints: string[]): Promise<number> => {
    if (fingerprints.length === 0) return 0;
    const today = new Date().toISOString().slice(0, 10);
    const used = sql<number>`case when ${appAiSettings.quotaDay} = ${today} then ${appAiSettings.quotaUsed} else 0 end`;
    const candidates = db.$with("candidates").as(
      db
        .select({
          id: issues.id,
          position: sql<number>`row_number() over (order by array_position(${sql.param(fingerprints)}::text[], ${issues.fingerprint}))`.as("position"),
        })
        .from(issues)
        .where(
          and(
            eq(issues.appId, appId),
            eq(issues.status, "unresolved"),
            inArray(issues.fingerprint, fingerprints),
            notExists(db.select({ issueId: issueSuggestions.issueId }).from(issueSuggestions).where(eq(issueSuggestions.issueId, issues.id))),
            exists(
              db
                .select({ id: activeApps.id })
                .from(activeApps)
                .innerJoin(activeProjects, eq(activeProjects.id, activeApps.projectId))
                .where(eq(activeApps.id, appId)),
            ),
          ),
        ),
    );
    const quota = db.$with("quota").as(
      db
        .update(appAiSettings)
        .set({
          quotaDay: today,
          quotaUsed: sql`${used} + least(${db.select({ n: count() }).from(candidates)}, ${appAiSettings.dailyLimit} - ${used})`,
        })
        .where(
          and(
            eq(appAiSettings.appId, appId),
            eq(appAiSettings.autoMinRate, sql`${minRate}::real`),
            gt(appAiSettings.dailyLimit, used),
            exists(db.select({ id: candidates.id }).from(candidates)),
          ),
        )
        .returning({
          granted: sql<number>`new.quota_used - (case when old.quota_day = ${today} then old.quota_used else 0 end)`.as("granted"),
        }),
    );
    const claimed = db.$with("claimed").as(
      db
        .insert(issueSuggestions)
        .select(
          db
            .select({ issueId: candidates.id })
            .from(candidates)
            .where(lte(candidates.position, sql`coalesce(${db.select({ granted: quota.granted }).from(quota)}, 0)`)),
        )
        .onConflictDoNothing()
        .returning({ issueId: issueSuggestions.issueId, generationId: issueSuggestions.generationId }),
    );
    const queued = db.$with("queued").as(
      db
        .insert(jobs)
        .select(
          db
            .select({
              id: claimed.generationId,
              name: sql<"issue.suggest">`${"issue.suggest"}::text`.as("name"),
              payload: sql<{ appId: string; issueId: string }>`jsonb_build_object('appId', ${appId}::text, 'issueId', ${claimed.issueId})`.as("payload"),
            })
            .from(claimed),
        )
        .returning({ id: jobs.id }),
    );
    const [row] = await db.with(candidates, quota, claimed, queued).select({ claimed: count() }).from(claimed);
    return row!.claimed;
  },

  fill: (
    issueId: string,
    text: string,
    model: string,
    refs: SuggestionRef[] | null,
    commit: string | null,
    job: SuggestionClaim,
  ): Promise<void> =>
    db.update(issueSuggestions)
      .set({ text, model, refs, commit })
      .where(pendingClaim(issueId, job))
      .then(() => undefined),

  noteError: (issueId: string, error: string, job: SuggestionClaim): Promise<void> =>
    db.update(issueSuggestions)
      .set({ error })
      .where(pendingClaim(issueId, job))
      .then(() => undefined),

  fail: (issueId: string, job: SuggestionClaim, error?: string): Promise<void> =>
    db.update(issueSuggestions)
      .set({ failed: true, ...(error && { error }) })
      .where(pendingClaim(issueId, job))
      .then(() => undefined),
};
