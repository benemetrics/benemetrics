import { db } from "db";
import { and, eq, exists, isNull, sql } from "drizzle-orm";
import type { SuggestionRef } from "shared/ai";
import { issueSuggestions } from "db/schema/ai";
import { issues } from "db/schema/issues";
import { jobs } from "db/schema/jobs";
import { appScope } from "../permissions/scope";
import { legacyQuotaIssues, quotaIssuesAt } from "./quota";

type ClaimStatus = 202 | 403 | 404 | 429 | 503;
type ClaimUser = { id: string; groups: ReadonlySet<string> };
type ClaimRequest =
  | { issueId: string; user: ClaimUser }
  | { minRate: number; fingerprints: string[] };

async function claimSuggestions(appId: string, request: ClaimRequest) {
  const app = sql`${appId}::uuid`;
  const manual = "issueId" in request;
  const scope = manual
    ? appScope(request.user.id, [...request.user.groups], appId)
    : sql`select true as writable
            from active_apps a join active_projects p on p.id = a.project_id
           where a.id = ${app}`;

  const target = manual
    ? sql`select i.id, 0 as position, (s.issue_id is not null and s.text is null and not s.failed) as pending
            from issues i left join issue_suggestions s on s.issue_id = i.id
           where i.app_id = ${app} and i.id = ${request.issueId}::uuid
             and exists (select 1 from ai_connection) and (select writable from scope)`
    : sql`select i.id, min(f.position) as position, false as pending
            from jsonb_array_elements_text(${JSON.stringify(request.fingerprints)}::text::jsonb)
                 with ordinality as f(fingerprint, position)
            join issues i on i.fingerprint = f.fingerprint and i.app_id = ${app}
           where i.status = 'unresolved'
             and exists (select 1 from scope)
             and not exists (select 1 from issue_suggestions s where s.issue_id = i.id)
           group by i.id`;
  const rate = manual ? sql`true` : sql`app_ai_settings.auto_min_rate = ${request.minRate}::real`;

  // ON CONFLICT evaluates against the latest settings row after waiting for
  // a concurrent reservation. The reservations and queue inserts commit together.
  const [row] = await db.execute<{ result: number }>(sql`
    with scope as (${scope}), target as (${target}), candidates as (
      select id, position from target where not pending
    ), quota as (
      insert into app_ai_settings (app_id, quota_at, quota_issue_ids)
      select ${app}, sampled.at,
             case when exists (select 1 from app_ai_settings where app_id = ${app})
               then '{}'::uuid[]
               else array(
                 select unnest(${legacyQuotaIssues(app, sql`sampled.at`)})
                 union select id from candidates
               )
             end
        from (select clock_timestamp() as at) sampled
       where exists (select 1 from candidates)
         ${manual ? sql`` : sql`and exists (select 1 from app_ai_settings where app_id = ${app} and ${rate})`}
      on conflict (app_id) do update
        set (quota_at, quota_issue_ids) = (
          select sampled.at, prior.ids || array(
            select c.id from candidates c
             where not (c.id = any(prior.ids))
             order by c.position
             limit (case when app_ai_settings.daily_limit is not null
                         then greatest(app_ai_settings.daily_limit - cardinality(prior.ids), 0) end)
          )
            from (select greatest(clock_timestamp(), app_ai_settings.quota_at) as at) sampled
            cross join lateral (
              select ${quotaIssuesAt(app, sql`sampled.at`)} as ids
            ) prior
        )
      where ${rate}
      returning quota_at, quota_issue_ids
    ), admitted as (
      select c.id, q.quota_at
        from candidates c cross join quota q
       where c.id = any(q.quota_issue_ids)
    ), claimed as (
      insert into issue_suggestions (issue_id, created_at)
      select id, quota_at from admitted
      on conflict (issue_id) ${manual
        ? sql`do update set text = null, model = null, refs = null, commit = null, error = null, failed = false,
                    generation_id = uuidv7(), created_at = excluded.created_at
                 where issue_suggestions.text is not null or issue_suggestions.failed`
        : sql`do nothing`}
      returning issue_id, generation_id
    ), queued as (
      insert into jobs (id, name, payload)
      select generation_id, 'issue.suggest', jsonb_build_object('appId', ${app}, 'issueId', issue_id)
        from claimed
    )
    ${manual
      ? sql`select case
          when not exists (select 1 from scope) then 404
          when not (select writable from scope) then 403
          when not exists (select 1 from ai_connection) then 503
          when not exists (select 1 from target) then 404
          when exists (select 1 from target where pending) or exists (select 1 from admitted) then 202
          else 429
        end as result`
      : sql`select count(*)::int as result from claimed`}
  `);
  return row!.result;
}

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
      })
      .from(issueSuggestions)
      .innerJoin(issues, eq(issues.id, issueSuggestions.issueId))
      .where(and(
        eq(issueSuggestions.issueId, issueId),
        eq(issues.appId, appId),
        generationId ? eq(issueSuggestions.generationId, generationId) : undefined,
      ))
      .then(([row]) => row),

  claim: (issueId: string, appId: string, user: ClaimUser) =>
    claimSuggestions(appId, { issueId, user }) as Promise<ClaimStatus>,

  claimAuto: (appId: string, minRate: number, fingerprints: string[]) =>
    fingerprints.length > 0
      ? claimSuggestions(appId, { minRate, fingerprints })
      : Promise.resolve(0),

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
