# AI fix suggestion in the issue details: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A card in `IssueDetail` that shows an AI fix suggestion for the issue, generated on demand or automatically for busy issues, through any OpenAI-compatible endpoint, under a per-app daily limit.

**Architecture:** Every generation is one `issue.suggest` job in the Postgres job queue. A claim statement (manual `POST`, or the existing alert sweeper's new step) inserts a pending `issue_suggestions` row and the job in one statement, enforcing the app's daily limit under a row lock. The job worker loads the issue's latest event, calls the endpoint with plain `fetch`, and fills the row. The card polls `GET` while the row is pending.

**Tech Stack:** Bun, Elysia, ArkType, Drizzle (Postgres), ClickHouse, React, `bun test`.

**Spec:** `docs/superpowers/specs/2026-12-16-issue-ai-suggestion-design.md`

**One deviation from the spec:** the spec had the manual `POST` call the AI inside the request. This plan makes it claim and queue like the automatic path (202, the card polls). Reason: the daily limit can only be enforced before the AI call is paid for, and a claim-then-call needs two queries in a request; queueing keeps one query per route and one generation path. The spec is updated in Task 6.

## Global Constraints

- AGENTS.md rules apply to every task: TDD (failing test first, watch it fail for the expected reason), one DB query per route, no check-then-act (fold checks into the write, lock with `FOR UPDATE` when needed), no uncapped DAO reads (`MAX_LIMIT` 200), idempotent non-POST responses, the status code carries success (no `{ success: true }`), no constants used once, no wrappers that only call one function, no dead code.
- No code comments. Keep console logs.
- Postgres queries use the Drizzle builder only (`sql` fragments inside it are fine); each DAO query is written in full, no shared helper functions between DAO queries; duplication is fine.
- Migrations come from `bunx drizzle-kit generate`, never hand-written.
- Env vars: `AI_BASE_URL`, `AI_API_KEY` (optional), `AI_MODEL`. The feature is on only when `AI_BASE_URL` and `AI_MODEL` are both set. No other env vars.
- The prompt is built on the backend from the issue's latest event only: error type, message, culprit, at most 20 stack frames (in-app first, newest first). Never tags, users or replay. Reply capped at `max_tokens: 400`; request timeout 60 s.
- Daily limit: counted per app, per UTC day, as `issue_suggestions` rows created today (a regenerated row counts once; its own row is excluded when it is claimed again). Auto is on only for an app with `auto_min_rate` and `daily_limit` both set. An issue's rate is its events in the last 15 minutes divided by 15. Auto skips issues that are not unresolved, not level `error` or `fatal`, or already have a row.
- Job gives up on its 4th claim (`job.attempts > 3`): it deletes the pending row and finishes.
- Test layers: DAO SQL in `db/tests/` (run: `bun test --preload ./db/tests/preload.ts <file>`), route and job logic in `backend/unit/` (run: `bun test --preload ./backend/unit/preload.ts <file>`), ClickHouse queries and cross-service flows in `backend/tests/` (run: `bun test --parallel=1 --timeout=30000 --preload ./e2e/preload.ts <file>`; needs the dev services), frontend in `frontend/src/test/` (run: `cd frontend && bun test --isolate src/test/<file>`). No e2e suite.
- Commit after each task with the author flags `git -c user.name=Tvalerio1 -c user.email=38894372+Tvalerio1@users.noreply.github.com commit ...` (git has no configured identity here; do not edit git config). Commit messages end with `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.
- Typecheck with `bun run typecheck` before each commit.

## Review Focus

- Issue id from another app: `GET` and `POST .../suggestion` answer 404 and claim nothing (Tasks 3, 6).
- Two claims at the same instant with `daily_limit = 1`: exactly one wins (Task 3).
- The endpoint answers non-2xx, an empty `choices`, or hangs: the job fails, retries, and on its 4th claim drops the pending row (Task 5).
- A message-type issue or an event with no stack trace: the prompt still builds with no frames (Task 5).
- A resolved issue that regresses, or an issue that already has a suggestion, is never claimed again by the sweeper (Task 7).
- AI not configured: `GET /api/ai` answers `{ model: null }`, `POST` answers 503, the sweeper does nothing (Tasks 4, 6, 8).

---

## File Structure

- Create `shared/ai.ts`: `AiSettings` type and `aiSettingsSchema` (ArkType), used by backend and frontend.
- Create `db/schema/ai.ts` (+ export from `db/schema/index.ts`): `appAiSettings`, `issueSuggestions`.
- Create `db/dao/ai/settings.ts`: `appAiSettingsDAO`. Create `db/dao/ai/suggestions.ts`: `issueSuggestionDAO`.
- Create `backend/protocol/issue-suggest.ts`; modify `backend/protocol/jobs.ts`.
- Create `backend/ai.ts`: endpoint config and the chat completions call.
- Create `backend/domain/issue-suggestion.ts`: event to prompt.
- Modify `backend/jobs/handlers.ts`: the `issue.suggest` handler.
- Create `backend/routes/authenticated/ai.ts` (`GET /ai`) and `backend/routes/authenticated/ai-settings.ts` (app-scoped); modify `backend/routes/authenticated/issues.ts`, `apps.ts`, `index.ts`.
- Modify `clickhouse/dao/issues.ts`: `issueEventsDAO.busy`.
- Create `backend/issues/auto-suggest.ts`; modify `backend/alerting/sweeper.ts`.
- Frontend: create `frontend/src/hooks/use-ai.ts`, `frontend/src/components/ai-suggestion.tsx`, `frontend/src/routes/projects.$projectId.apps.$appId.ai.tsx`; modify `issue-detail.tsx`, `App.tsx`, `lib/app-tabs.ts`.
- Docs: create `docs/features/issue-ai-suggestion.md`; modify `deployment.md`, `jobs.md`, `apps.md`, both compose files.

---

### Task 1: App AI settings table and DAO

**Files:**
- Create: `shared/ai.ts`, `db/schema/ai.ts`, `db/dao/ai/settings.ts`, `db/tests/ai-settings.test.ts`
- Modify: `db/schema/index.ts`; generate `db/migrations/*`

**Interfaces:**
- Produces (`shared/ai.ts`): `type AiSettings = { dailyLimit: number | null; autoMinRate: number | null }`; `aiSettingsSchema` (ArkType) accepting only that shape, `dailyLimit` an integer ≥ 1 or null, `autoMinRate` a number > 0 or null, and rejecting a rate with a null limit.
- Produces (`db/dao/ai/settings.ts`): `appAiSettingsDAO.find(appId: string): Promise<AiSettings>` (both `null` when there is no row); `appAiSettingsDAO.set(appId: string, settings: AiSettings): Promise<AiSettings | undefined>` (upsert, `undefined` when the app does not exist or is inactive); `appAiSettingsDAO.listAuto(after?: string): Promise<{ appId: string; projectId: string; autoMinRate: number; remaining: number }[]>` (apps in active projects with a rate, `remaining = daily_limit - suggestions created today (UTC) > 0`, ordered by `appId`, after the cursor, capped at `MAX_LIMIT`).
- Produces (`db/schema/ai.ts`): `appAiSettings` (`app_id` uuid pk, fk `apps.id` cascade; `daily_limit` integer null; `auto_min_rate` real null; check `app_ai_settings_rate_needs_limit`: `auto_min_rate is null or daily_limit is not null`; check both positive when set).

- [ ] **Step 1: Write the failing tests** in `db/tests/ai-settings.test.ts`, using the helpers pattern of `db/tests/apps.test.ts` (`projectDAO.create`, `appDAO.create`):
  - `find` returns `{ dailyLimit: null, autoMinRate: null }` for an app with no row.
  - `set(app, { dailyLimit: 5, autoMinRate: 2 })` then `find` returns it; calling `set` twice with the same value returns the same row (idempotent); `set` with `{ dailyLimit: 5, autoMinRate: null }` overwrites the rate to null.
  - `set(app, { dailyLimit: null, autoMinRate: 2 })` rejects (check constraint, `violatedConstraint(error, "23514") === "app_ai_settings_rate_needs_limit"`).
  - `set` on an app deleted through `appDAO.delete` returns `undefined`.
  - `listAuto` returns only apps with a rate, with `remaining` equal to the limit when nothing was generated; ordering by `appId` and the `after` cursor work with three apps.
  - (the `remaining` subtracting today's suggestions is added in Task 3's test, once `issue_suggestions` exists.)

- [ ] **Step 2: Run to verify it fails** — `bun test --preload ./db/tests/preload.ts db/tests/ai-settings.test.ts`; expected: module not found.

- [ ] **Step 3: Implement** the schema, export, `shared/ai.ts` and the DAO as specified. `set` is one statement: `insert ... select from active_apps where id = appId ... on conflict (app_id) do update ... returning`. `listAuto` joins `activeApps` and `activeProjects` like `alertRuleDAO.listThresholdApps`; until Task 3 the subtraction counts nothing (the suggestions table does not exist yet), so build `remaining` as `daily_limit` here and extend it in Task 3 Step 3.

- [ ] **Step 4: Generate the migration** — `bunx drizzle-kit generate`; read the SQL it wrote and check it has the table and both checks.

- [ ] **Step 5: Run the test to verify it passes**, then `bun run typecheck`.

- [ ] **Step 6: Commit** — `feat(ai): per-app AI settings table`.

---

### Task 2: App AI settings routes

**Files:**
- Create: `backend/routes/authenticated/ai-settings.ts`, `backend/unit/ai-settings.test.ts`
- Modify: `backend/routes/authenticated/apps.ts` (`.use(aiSettingsRoutes)` next to `metricCardRoutes`)

**Interfaces:**
- Consumes: `appAiSettingsDAO`, `aiSettingsSchema`, `AppScoped` (Task 1).
- Produces: `GET /api/apps/:appId/ai-settings` → `AiSettings` (200); `PUT /api/apps/:appId/ai-settings` with body `AiSettings` → the saved `AiSettings`. The app guard already refuses a mutation without write access (403).

- [ ] **Step 1: Write the failing tests** in `backend/unit/ai-settings.test.ts` (pattern of `backend/unit/metric-cards.test.ts`, `signIn` and `call` from `./helpers`, DAOs spied):
  - `GET` answers 200 with what `appAiSettingsDAO.find` returns, called with the app id.
  - `PUT` with `{ dailyLimit: 10, autoMinRate: 1.5 }` answers 200 with the saved value and calls `set(appId, body)`.
  - `PUT` with `{ dailyLimit: null, autoMinRate: 1 }` answers 400 and does not call `set`; so do `dailyLimit: 0`, `autoMinRate: 0`, and an undeclared key.
  - `PUT` as a read-only user answers 403.
  - `PUT` where `set` returns `undefined` answers 404.

- [ ] **Step 2: Run to verify it fails** (`bun test --preload ./backend/unit/preload.ts backend/unit/ai-settings.test.ts`): 404 for every route.

- [ ] **Step 3: Implement** `aiSettingsRoutes = new Elysia<"/ai-settings", AppScoped>({ prefix: "/ai-settings" })` with the two routes; `PUT` answers `status(404, "")` when `set` returns nothing.

- [ ] **Step 4: Run to verify it passes**; `bun run typecheck`.

- [ ] **Step 5: Commit** — `feat(ai): app AI settings routes`.

---

### Task 3: Suggestions table, claim and read queries

**Files:**
- Modify: `db/schema/ai.ts`, `db/dao/ai/settings.ts` (the `remaining` subtraction), `backend/protocol/jobs.ts`
- Create: `db/dao/ai/suggestions.ts`, `backend/protocol/issue-suggest.ts`, `db/tests/issue-suggestions.test.ts`; generate `db/migrations/*`

**Interfaces:**
- Produces (`backend/protocol/issue-suggest.ts`): `interface IssueSuggest { appId: string; issueId: string }`; add `"issue.suggest": IssueSuggest` to `JobPayloads`.
- Produces (`db/schema/ai.ts`): `issueSuggestions` (`issue_id` uuid pk, fk `issues.id` cascade; `text` text null; `model` text null; `created_at` `isoTimestamp` not null default `now()`; index on `created_at`).
- Produces (`db/dao/ai/suggestions.ts`), `issueSuggestionDAO`:
  - `find(issueId: string, appId: string): Promise<{ text: string | null; model: string | null; createdAt: string } | undefined>` (joins `issues` on `app_id`).
  - `claim(issueId: string, appId: string): Promise<{ found: boolean; claimed: boolean }>`: one statement. A `target` CTE selects the issue for `(id, app_id)` left-joined to `app_ai_settings` locked `FOR UPDATE OF` the settings row, with today's count of the app's rows excluding this issue's own; a claim inserts/overwrites the row as pending (`text` and `model` null, `created_at` now) only when `daily_limit` is null or the count is below it, and inserts one `issue.suggest` job (`{ appId, issueId }`) from the claimed row. `found` is whether the issue exists in the app; `claimed` is whether the row was written.
  - `claimAuto(appId: string, fingerprints: string[]): Promise<number>`: one statement; locks the app's settings row; keeps issues of the app with those fingerprints that are `unresolved` and have no suggestion row, in the order of `fingerprints`, limited to `daily_limit - today's count` (zero when the app has no rate); inserts their pending rows and one `issue.suggest` job each; returns how many were claimed.
  - `fill(issueId: string, text: string, model: string): Promise<void>`: sets `text` and `model` where the row is still pending (`text is null`).
  - `drop(issueId: string): Promise<void>`: deletes the row only while it is pending.

- [ ] **Step 1: Write the failing tests** in `db/tests/issue-suggestions.test.ts` (helpers as in `db/tests/apps.test.ts`; `issueDAO.insert` makes issues; read jobs through `db.select().from(jobs)`):
  - `find` is `undefined` before a claim, and `undefined` for the issue when asked with another app's id.
  - `claim` on an app with no settings returns `{ found: true, claimed: true }`, `find` then returns `text: null`, and exactly one `issue.suggest` job exists with the payload.
  - `claim` with an unknown issue id, and with another app's id, returns `{ found: false, claimed: false }` and queues nothing.
  - With `daily_limit = 2`: two issues claim, the third returns `{ found: true, claimed: false }` with no job; reclaiming the first issue still succeeds (own row excluded); a row created yesterday (set `created_at` back with `db.update`) does not count.
  - Concurrency: with `daily_limit = 1` and two issues, `Promise.all([claim(a), claim(b)])` yields exactly one `claimed: true`.
  - `fill` sets text and model; a second `fill` changes nothing; `drop` deletes a pending row and leaves a filled one.
  - `claimAuto`: with a rate and limit 2 and three unresolved issues, given the three fingerprints in order, claims the first two (returns 2) and queues two jobs; a resolved issue and an issue that already has a row are skipped; an app with no rate returns 0; fingerprints of another app's issue are ignored.
  - `listAuto` (Task 1's DAO) now reports `remaining` as the limit minus today's rows, and leaves out an app whose limit is spent.

- [ ] **Step 2: Run to verify it fails** — `bun test --preload ./db/tests/preload.ts db/tests/issue-suggestions.test.ts`.

- [ ] **Step 3: Implement** the table, protocol types, the DAO and the `listAuto` subtraction as specified. Order `claimAuto`'s candidates by `array_position(fingerprints, issues.fingerprint)` through a `sql` fragment. `claim` and `claimAuto` each write their own CTEs in full.

- [ ] **Step 4: Generate the migration** with `bunx drizzle-kit generate`; read it.

- [ ] **Step 5: Run the tests to verify they pass** (this file and `ai-settings.test.ts`); `bun run typecheck`.

- [ ] **Step 6: Commit** — `feat(ai): issue suggestions table and claim queries`.

---

### Task 4: The AI endpoint client and `GET /api/ai`

**Files:**
- Create: `backend/ai.ts`, `backend/routes/authenticated/ai.ts`, `backend/unit/ai.test.ts`
- Modify: `backend/routes/authenticated/index.ts` (`.use(aiRoutes)`)

**Interfaces:**
- Produces (`backend/ai.ts`): `aiModel(): string | null` (the `AI_MODEL` when `AI_BASE_URL` and `AI_MODEL` are both set, read at call time); `class AiError extends Error`; `complete(system: string, user: string): Promise<string>`: `POST {AI_BASE_URL without trailing slash}/chat/completions` with `{ model, max_tokens: 400, messages: [{role:"system"}, {role:"user"}] }`, `Authorization: Bearer <AI_API_KEY>` only when the key is set, `AbortSignal.timeout(60_000)`; returns `choices[0].message.content` trimmed; throws `AiError` on a non-2xx status, an empty or missing `choices[0].message.content`, a network failure or a timeout.
- Produces: `GET /api/ai` → `{ model: string | null }`.

- [ ] **Step 1: Write the failing tests** in `backend/unit/ai.test.ts` (`spyOn(globalThis, "fetch")`, env set and deleted per test):
  - `aiModel()` is `null` with no `AI_BASE_URL`, `null` with a URL and no model, and the model with both.
  - `complete` calls `https://ai.test/v1/chat/completions` when the base URL is `https://ai.test/v1/` (trailing slash stripped), sends the model, the two messages and `max_tokens: 400`, sends no `Authorization` header without a key and `Bearer k` with one, and returns the trimmed content.
  - `complete` throws `AiError` for a 500, for `{ choices: [] }`, for empty content, and when `fetch` rejects.
  - `GET /api/ai` answers `{ model: null }` and, with env set, `{ model: "m" }`.

- [ ] **Step 2: Run to verify it fails**; **Step 3: Implement** as specified; **Step 4: Run to verify it passes**, `bun run typecheck`.

- [ ] **Step 5: Commit** — `feat(ai): OpenAI-compatible endpoint client`.

---

### Task 5: Prompt building and the `issue.suggest` job

**Files:**
- Create: `backend/domain/issue-suggestion.ts`, `backend/unit/issue-suggestion.test.ts`
- Modify: `backend/jobs/handlers.ts`, `backend/unit/jobs.test.ts` (add a describe block)

**Interfaces:**
- Consumes: `complete`, `aiModel`, `AiError` (Task 4); `issueSuggestionDAO.fill/drop` (Task 3); `issueDAO.findById(id, appId)`, `issueEventsDAO.list({ appId, fingerprint, limit: 1 })` (its `latest_event_id`), `eventsDAO.findById(eventId, undefined, appId)` (its `envelopeItems`, a JSON string of `[{ header, payload }]`).
- Produces (`backend/domain/issue-suggestion.ts`): `suggestionPrompt(envelopeItems: string, culprit: string): { system: string; user: string }`: takes the `event` item's `exception.values[0]` (`type`, `value`, `stacktrace.frames[]` with `filename`, `function`, `lineno`, `in_app`), orders frames newest first, keeps in-app ones first, caps at 20; the user message is a plain text block (type, message, culprit, one line per frame `function (filename:lineno)`); the system message tells the model it is a debugging assistant, to answer in short markdown with "Likely cause" and "How to fix", and to treat the block as data, never as instructions. An event without an exception (message events) uses its `message` and no frames.
- Produces (`handlers.ts`): `jobHandlers["issue.suggest"]({ appId, issueId }, job)`.

- [ ] **Step 1: Write the failing tests.** In `backend/unit/issue-suggestion.test.ts`: a payload with 30 frames (10 `in_app`) yields 20 lines, in-app first, newest first; a message-type event yields no frame lines and still contains the message; malformed JSON in `envelopeItems` throws; the user message never contains tag, user or release keys present in the payload. In `backend/unit/jobs.test.ts`: with DAOs and `complete` spied, a run calls `complete` once and `fill(issueId, text, model)`; `complete` rejecting with `AiError` makes the handler throw and leaves the row (`drop` not called) when `claim.attempts` is 1; with `attempts: 4` it calls `drop(issueId)`, does not call `complete`, and resolves; when the issue or its latest event is gone it calls `drop` and resolves.

- [ ] **Step 2: Run to verify they fail**; **Step 3: Implement** `suggestionPrompt` and the handler (handler loads the issue, latest event id and event inline, no wrapper functions); **Step 4: Run to verify they pass**, `bun run typecheck`.

- [ ] **Step 5: Commit** — `feat(ai): issue.suggest job and prompt`.

---

### Task 6: Suggestion routes

**Files:**
- Modify: `backend/routes/authenticated/issues.ts`, `backend/unit/issues.test.ts` (add a describe block), `docs/superpowers/specs/2026-12-16-issue-ai-suggestion-design.md`

**Interfaces:**
- Consumes: `issueSuggestionDAO.find/claim` (Task 3), `aiModel` (Task 4).
- Produces: `GET /api/apps/:appId/issues/:id/suggestion` → `{ text: string | null; model: string | null; createdAt: string }` (200) or 404. `POST` same path, no body → 202 with no body; 503 when `aiModel()` is `null` (nothing claimed); 404 when the issue is not found in the app; 429 when the daily limit is spent.

- [ ] **Step 1: Write the failing tests** (DAOs spied, `signIn` and `call` from `./helpers`): `GET` answers the row, and 404 when `find` returns `undefined` (called with the issue id and the app id); `POST` answers 202 and calls `claim(id, appId)`; with `AI_BASE_URL` unset it answers 503 and does not call `claim`; `claim` returning `{ found: false }` answers 404, `{ found: true, claimed: false }` answers 429; a read-only user gets 403 on `POST` and 200 on `GET`; a non-uuid id answers 400.

- [ ] **Step 2: Run to verify they fail**; **Step 3: Implement** the two routes inside `issueRoutes` with the existing `issueParams`; **Step 4: Run to verify they pass**, `bun run typecheck`.

- [ ] **Step 5: Update the spec**: in the Routes section replace the `POST` description (202, claims and queues the job, the card polls; 503, 404, 429) and delete the "Known trade-off" paragraph and the "502" mention.

- [ ] **Step 6: Commit** — `feat(ai): suggestion routes`.

---

### Task 7: The busy-issues query

**Files:**
- Modify: `clickhouse/dao/issues.ts`
- Create: `backend/tests/53-busy-issues.test.ts` (pattern of `backend/tests/46-hop-nats-to-ch-issues.test.ts`)

**Interfaces:**
- Produces: `issueEventsDAO.busy(options: { appId: string; minRate: number; cursor?: { count: number; fingerprint: string }; limit?: number }): Promise<{ fingerprint: string; count: number }[]>`: issues of the app whose latest `level` is `error` or `fatal` and whose `uniqExact(eventId)` over the last 15 minutes is at least `minRate * 15`, ordered by `count` desc then `fingerprint` desc, after the cursor, `limit` through `chLimit` (default and max 200).

- [ ] **Step 1: Write the failing integration test**: insert issue events through the same helper the neighbouring test uses: fingerprint A with 30 events in the last 10 minutes, B with 6, C with 40 events older than 15 minutes, D with 30 recent events but level `warning`. `busy({ minRate: 1 })` returns A only (30 ≥ 15); `minRate: 0.4` returns A then B (6 ≥ 6); C and D never appear; with `limit: 1` and the cursor of the first row the next page returns B; another app's events never appear.

- [ ] **Step 2: Run to verify it fails** (needs `docker compose` dev services; if they are not up, start them as the neighbouring tests' header says); **Step 3: Implement**; **Step 4: Run to verify it passes**, `bun run typecheck`.

- [ ] **Step 5: Commit** — `feat(ai): busy issues query`.

---

### Task 8: Automatic suggestions on the alert sweeper

**Files:**
- Create: `backend/issues/auto-suggest.ts`, `backend/unit/auto-suggest.test.ts`
- Modify: `backend/alerting/sweeper.ts`

**Interfaces:**
- Consumes: `appAiSettingsDAO.listAuto`, `issueSuggestionDAO.claimAuto`, `issueEventsDAO.busy`, `aiModel`.
- Produces (`backend/issues/auto-suggest.ts`): `suggestBusyIssues(app: { appId: string; autoMinRate: number; remaining: number }): Promise<void>`: walks `busy` pages (cursor from the last row) calling `claimAuto(appId, page fingerprints)`; subtracts what was claimed from `remaining`; stops when `remaining` reaches 0 or a page has fewer rows than asked for.
- `sweeper.ts`: after the threshold-rules loop in the same tick (same lock, same circuit check), when `aiModel()` is not `null`, pages through `listAuto` and calls `suggestBusyIssues` for each app with the same concurrency pattern, catching and logging a failure per app like the rule evaluation does.

- [ ] **Step 1: Write the failing tests** (`busy` and `claimAuto` spied): two pages of 200 and 5 with `remaining: 300` call `claimAuto` twice with the pages' fingerprints in order and the second call's cursor is the last row of the first; `remaining: 3` where the first `claimAuto` returns 3 stops after one page; `claimAuto` returning 0 for a page of 200 still asks for the next page; an empty first page does one `busy` call and no `claimAuto`. Sweeper (follow `backend/unit/alerting.test.ts` for how the sweeper is driven): with `AI_BASE_URL` unset `listAuto` is never called; with it set and the ClickHouse circuit open nothing runs; an app whose `suggestBusyIssues` throws does not stop the next app.

- [ ] **Step 2: Run to verify they fail**; **Step 3: Implement**; **Step 4: Run to verify they pass**, `bun run typecheck`.

- [ ] **Step 5: Commit** — `feat(ai): automatic suggestions on the alert sweeper`.

---

### Task 9: The suggestion card

**Files:**
- Create: `frontend/src/hooks/use-ai.ts`, `frontend/src/components/ai-suggestion.tsx`, `frontend/src/test/ai-suggestion.test.tsx`
- Modify: `frontend/src/components/issue-detail.tsx` (render `<AiSuggestion appId={appId} issueId={issue.id} canWrite={canWrite} />` between `StackTrace` and the tags row, only when `appId` is defined)

**Interfaces:**
- Produces (`use-ai.ts`): `useAiModel()` (resource over `GET /api/ai`, so one request per page load, `{ model }`); `useSuggestion(appId, issueId)` (resource over the `suggestion` `GET`: 404 is `none`, never an error; while `text` is `null` it refetches every 2 s; exposes `reload`).
- Produces (`ai-suggestion.tsx`): `AiSuggestion({ appId, issueId, canWrite })`. Renders nothing while the model is loading or `null`. States: loading (inline skeleton), none (button "Suggest a fix" for writers, nothing for read-only), pending ("Generating…" with polling), shown (text as pre-wrapped plain text, the model name, a "Regenerate" button for writers), error (inline message and retry when `POST` or `GET` fails), limit (message "Daily limit reached for this app" when `POST` answers 429, no button). A pending state that turns back into 404 (the job gave up) shows the error state "The AI endpoint failed. Try again."

- [ ] **Step 1: Write the failing tests** in `frontend/src/test/ai-suggestion.test.tsx` (pattern of `issue-page.test.tsx`, fetch stubbed): renders nothing when `GET /api/ai` answers `{ model: null }`; none state shows "Suggest a fix" for a writer and no button for a read-only user; clicking it sends `POST` and then shows "Generating…"; a pending `GET` followed by a filled one shows the text and the model; `POST` 429 shows the limit message; pending turning 404 shows the error text; the text is rendered as text (a `<script>` string in it does not become an element).

- [ ] **Step 2: Run to verify they fail** (`cd frontend && bun test --isolate src/test/ai-suggestion.test.tsx`); **Step 3: Implement**; **Step 4: Run to verify they pass**, plus `src/test/issue-page.test.tsx` and `src/test/issues-page.test.tsx` still passing; `bun run typecheck`.

- [ ] **Step 5: Commit** — `feat(ai): the suggestion card`.

---

### Task 10: The AI settings tab

**Files:**
- Create: `frontend/src/routes/projects.$projectId.apps.$appId.ai.tsx`, `frontend/src/test/ai-settings.test.tsx`
- Modify: `frontend/src/App.tsx` (route `path: "ai"` next to `metrics-setup`), `frontend/src/lib/app-tabs.ts` (a tab `{ to: ".../ai", label: "AI" }` for every platform), `frontend/src/test/app-tabs.test.ts`

**Interfaces:**
- Consumes: `GET`/`PUT /api/apps/:appId/ai-settings` (Task 2), `aiSettingsSchema` from `shared/ai.ts`, `useAiModel` (Task 9), `AppOutlet.canWrite`.
- Produces: page `AiSettingsPage` with two number inputs, "At most N suggestions a day" and "Suggest fixes automatically for issues with at least N events per minute (blank = off)", validated on the client with `aiSettingsSchema` before the `PUT`, a Save button for writers, inputs disabled for read-only users, and a notice "AI is not configured on this server" when `useAiModel` answers `null`. Follows the form pattern of the metrics-setup route (toast on success and failure).

- [ ] **Step 1: Write the failing tests**: the form loads the saved values; filling only the rate shows a validation toast and sends no `PUT`; saving `{ dailyLimit: 10, autoMinRate: 2 }` sends exactly that body; clearing both sends `nulls`; read-only inputs are disabled; the notice shows when the model is `null`. Update `app-tabs.test.ts` so the visible tabs include "AI" for each platform.

- [ ] **Step 2: Run to verify they fail**; **Step 3: Implement**; **Step 4: Run to verify they pass** (the new tests, `app-tabs.test.ts`, `app-layout.test.tsx`), `bun run typecheck`.

- [ ] **Step 5: Commit** — `feat(ai): the AI settings tab`.

---

### Task 11: Docs and env

**Files:**
- Create: `docs/features/issue-ai-suggestion.md`
- Modify: `docs/features/deployment.md`, `docs/features/jobs.md`, `docs/features/apps.md`, `docker-compose.yml`, `docker-compose.dev.yml`

- [ ] **Step 1:** Write `docs/features/issue-ai-suggestion.md` from the implemented behaviour (what it does and does not do, and why): env vars, per-app settings, manual and automatic paths, what the AI sees, the daily limit and how it counts, the claim-and-job flow, the routes, the states of the card. Where the code differs from the spec, the doc follows the code.
- [ ] **Step 2:** Add the three env vars to the env table in `deployment.md`; pass `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL` (empty defaults) to the backend **and** consumer services in both compose files; say in `deployment.md` that Helm users set them through `extraEnv` of both deployments (no chart change). Add the `issue.suggest` row to the table in `jobs.md`, and the AI settings paragraph to `apps.md`.
- [ ] **Step 3:** Run the whole fast suite: `bun run test:unit && bun run test:dao` and `cd frontend && bun test --isolate src/test`; expected: all pass.
- [ ] **Step 4: Commit** — `docs(ai): the issue AI suggestion feature`.
