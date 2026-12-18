# AI fix suggestion in the issue details

## Intent

A small card inside `IssueDetail` that suggests how to fix the error. Whoever
runs Benemetrics brings their own AI: any endpoint that speaks the OpenAI chat
completions protocol (OpenAI, Ollama, vLLM, LM Studio, OpenRouter, Gemini and
Claude through their compatible endpoints), set by env vars. The suggestion can
be made on demand with a button, or automatically for the issues that matter,
within a daily limit set per app, so the cost stays bounded.

## Goals

- One card in `IssueDetail`, so it shows in the issues list panel, the mobile
  sheet and the standalone issue page.
- Any OpenAI-compatible endpoint, configured by env vars only.
- Nothing leaves the server unless the operator configures an endpoint.
- One answer per issue, generated once, kept, and shown to everyone.
- Automatic suggestions for busy issues, turned on per app, under a hard daily
  cap.

## Non-goals

- Native provider APIs (Anthropic Messages, Gemini native).
- Streaming, chat follow-ups, auto-applying fixes, per-user keys.
- Sending user identifiers, tags or event payloads other than the stack to the
  AI.
- Generating on ingest, or when someone opens an issue.
- An AI card on the Performance tab. Dropped for now. If it returns, the idea
  is to hang it on a latency alert rule firing (p99 over its window), reusing
  this feature's client.

## Anti-goals

- The key reaching the browser.
- A feature that costs money or sends data just by opening an issue.
- A card that shows when the operator did not configure AI.
- Cost that production traffic can push past the cap.

## Approaches considered

- **A. OpenAI-compatible endpoint only (chosen).** Plain `fetch` to
  `{AI_BASE_URL}/chat/completions`. One wire format, no new dependency, works
  with local models.
- B. Per-provider adapters (`AI_PROVIDER`). Claude native, but two wire formats
  to maintain.
- C. Vercel AI SDK. Heavy dependency, still needs a provider selector.

For cost: a threshold alone has no ceiling; a daily limit alone ignores which
issues matter. **Chosen: both**, a per-app threshold for eligibility and a
per-app daily limit spent on the highest-impact issues first.

## Design (my calls, except where noted)

**Env** (decided by the user): `AI_BASE_URL`, `AI_API_KEY` (optional, local
models need none), `AI_MODEL`. `AI_BASE_URL` unset means the feature is off.
There is no global limit in env: the limits are per app (below).

**Per-app settings** (decided by the user): a separate table
`app_ai_settings`, like `app_services` (`app_id` pk, fk to `apps` with cascade),
with two nullable columns. `auto_min_rate` is events per minute, and
`daily_limit` is the most suggestions the app may generate in a UTC day. A check
constraint refuses a rate without a limit, so auto can never run without a
ceiling. An app with no row, or with both `null`, has no automatic suggestions
and no limit on the manual button. A rate with a limit turns auto on. A limit
alone only caps the manual button, because a person chose each click. An issue's
rate is its events in the last 15 minutes divided by 15 (the window is my call,
fixed).

They have their own resource, not the app's `PATCH`: `GET` and `PUT
/api/apps/:appId/ai-settings`. `GET` returns both as `null` when there is no
row. `PUT` upserts the row with both values, so repeating it changes nothing.
Whoever can edit the app today may call it (my call). With no global ceiling,
the most an operator can spend a day is the sum of the apps' limits.

**Data.** Besides `app_ai_settings`, a new table `issue_suggestions`: `issue_id` (pk, fk to `issues`,
cascade), `text` (null while pending), `model`, `created_at`. Migration through
`bunx drizzle-kit generate`. Postgres is the source of truth. No Redis in
front: it is one primary-key lookup, and a miss is never cached anyway. The
budget is the count of the app's rows created today; no separate counter. Regenerating an
issue replaces its row, so repeated regenerations of the same issue in a day
count once (accepted looseness).

**Routes** (app-scoped authenticated routes):

- `GET /api/ai` returns `{ model: string | null }`. `null` means off. The
  frontend reads it once and hides the card when it is `null`.
- `GET /api/apps/:appId/issues/:id/suggestion` returns the saved suggestion
  (`text` is `null` while the sweeper's job is still generating it), or 404 when
  there is none. One `SELECT` joined with `issues` on `app_id`.
- `POST /api/apps/:appId/issues/:id/suggestion` generates (or regenerates) and
  saves it. No body. Needs write access, since it spends money. One scoped
  upsert; no row means 404. 503 when AI is off, 429 when the app's daily
  limit is spent, 502 when the endpoint fails or times out.

**Context sent.** The backend builds the prompt itself, because the automatic
path has no browser: it loads the issue's latest event (stack frames, error
type, message, culprit) through the same read the issue detail uses, keeps the
in-app frames first and caps them at about 20, and wraps them in a fixed system
prompt. The reply is capped at about 400 tokens. Tags, users and replay are
never sent. Since the client sends no content, the endpoint cannot be used as a
free chat proxy.

**Automatic generation, on the existing alert sweeper** (decided by the user:
no new cron). `backend/alerting/sweeper.ts` already runs every minute
(`ALERT_EVALUATION_CRON`) under one Redis lock, skips when ClickHouse's circuit
is open, and walks the apps a page at a time. After it evaluates an app's alert
rules, it also looks at that app's issues, when AI is on and the app's `app_ai_settings`
has a rate (and so a limit):

1. One ClickHouse query returns the app's issues whose rate over the last 15
   minutes meets the rate, busiest first.
2. One Postgres statement keeps only those that are unresolved, level error or
   fatal and without a suggestion, limited to what is left of the app's limit today,
   inserts their `issue_suggestions` row (pending, no text yet) so two replicas
   never take the same issue, and in the same statement queues one
   `issue.suggest` job per row, as `jobs.md` describes for every job.
3. The job worker (the consumer process) loads the event, calls the AI and
   fills the row. A failure retries with the queue's backoff, so the sweeper
   never waits on an AI call and a slow or down endpoint cannot delay alerts.
   The handler gives up and deletes its pending row after a few attempts,
   because the queue otherwise retries forever.

The manual button stays a plain request: the person clicks and waits for the
answer, with no job. A pending row counts toward the app's limit and shows the
card as "generating".

**Known trade-off.** The POST calls the AI before the upsert confirms the issue
exists, so a made-up issue id wastes one AI call before returning 404.
Checking first would be a second query; the caller is already authenticated
with write access to the app, so I accept it.

**Frontend.** A new `AiSuggestion` card between the stack trace and the tags.
States: loading (inline skeleton), none ("Suggest a fix" button, hidden for
read-only viewers), shown (markdown text, model name, "Regenerate" for
writers), generating, error (inline message with retry), budget spent
(message, no button). The suggestion is rendered as text, never as raw HTML.
The app settings form gets two fields: "At most N suggestions a day" and
"Suggest fixes automatically for issues with at least N events per minute"
(blank = off; the second requires the first).

**Docs.** New `docs/features/issue-ai-suggestion.md`; the three env vars added to
`docs/features/deployment.md`, the helm values and the compose files; the app
AI settings added to `docs/features/apps.md`; the `issue.suggest` job added to the
table in `docs/features/jobs.md`.

## Tests (TDD, lowest layer)

- `db/tests/`: the DAO queries (settings upsert and the rate-needs-limit check,
  scoped read, scoped upsert, claim limited by
  the app's limit, 404 in another app, eligibility filter).
- `backend/unit/`: route logic and validation (off returns 503, read-only
  cannot POST, limit spent returns 429, provider error returns 502) and the
  sweeper step and the job handler, with `fetch` mocked.
- Frontend: the card's states.
- No e2e.

## Left to the builder

Exact system prompt wording, frame cap, request timeout, markdown renderer (reuse one if the frontend has it, otherwise
plain pre-wrapped text), how many attempts the job makes.
