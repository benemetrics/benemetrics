# Self-tracking

Benemetrics can report its own errors and performance traces to one of its own
apps, so a failing deployment shows up in the issues list like any other
service. It is off until a DSN is set: with no variable, the SDK is never
initialised and nothing is sent.

## Setup

Create two apps in the UI, a `backend` app and a `frontend` app, and put their
DSNs in the environment. A third, an `ai` app, receives the AI calls (see
[AI calls](#ai-calls)):

| Variable              | Read by                  | Reports                                              |
| --------------------- | ------------------------ | ---------------------------------------------------- |
| `SENTRY_DSN`          | The API, the ingest API and the consumer | Backend errors, and traces of UI-facing `/api` calls |
| `SENTRY_DSN_FRONTEND` | The API, at page request | The browser's errors and traces                      |
| `SENTRY_DSN_AI`       | The API and the consumer | One trace per AI fix suggestion call (consumer); the app the issue card links to (API) |

The API renders `SENTRY_DSN_FRONTEND` into the page as a `<meta data-oidc>`
tag, like the OIDC settings, so one image serves any deployment. The browser
initialises `@sentry/react` only when the tag is present. The server render
never initialises it. Helm sets them with `selfTracking.dsn` and
`selfTracking.frontendDsn` and `selfTracking.aiDsn` (the consumer receives the DSN
and the AI one; the API receives all three); Docker
Compose reads the same variable names.

The frontend app's allowed origins must include the UI's own origin, or the
browser's reports are refused (see Sending data in [apps.md](apps.md)).

## What is reported

Errors, to the backend app:

- A 5xx response of the API (a thrown error, a failed NATS publish, or a
  handler that answers 500 or more).
- Uncaught exceptions and unhandled rejections of the process, which then
  exits as before.
- Background failures: a job that fails (each attempt), a failed lease
  renewal, a job worker that has to restart, an event the consumer could not
  apply, a threshold rule or a whole alert sweep that fails, a failed
  symbolication, a replay segment dropped after a storage failure, a failed
  flag exposure publish, a failed issue cleanup, and a boot failure.

Not reported, because it is a condition of the data and not a defect: an
unparsable event, a notification a channel refused (it is retried), 4xx
answers, and the retries while NATS is reconnecting.

Traces, only for the UI-facing `/api` routes: one transaction per request,
named by its route (`GET /api/apps/:appId/events`, never an id). The browser's
pageload and navigations are in the same trace, because the SPA sends
`sentry-trace` on same-origin `/api` calls only. Inside a transaction, child
spans:

| Work                         | `op`             | Name and data                                        |
| ---------------------------- | ---------------- | ---------------------------------------------------- |
| Postgres query               | `db`             | `db.system=postgresql`                               |
| Postgres transaction         | `db.transaction` | its queries are nested under it                      |
| ClickHouse query or insert   | `db`             | `db.system=clickhouse`; each retry attempt           |
| Redis cache read             | `cache.get`      | `cache.key` (the cached tree), `cache.hit`           |
| NATS publish                 | `queue.publish`  | `publish <first subject segment>`, `messaging.system=nats` |
| S3 call                      | `storage`        | `S3 <method>`, `storage.system=s3`                   |

No UI-facing route publishes to NATS today, so a NATS span appears only when a
request awaits a publish.

Deliberately not traced: ingestion, source-map upload, flag evaluation, assets
and the consumer. Ingestion is the route that carries the reports, so tracing
it would make every report create another one.

## AI calls

With `SENTRY_DSN_AI` set to the DSN of an `ai` app, every call the server
makes to the configured AI model for an issue fix suggestion (see
[AI fix suggestions](issue-ai-suggestion.md)) is sent to that app as an OTLP
`chat` span: the model, the provider (named from the host of the endpoint, `openai` or `openrouter` for example, else the host, so
the built-in prices apply), the tokens when the provider reports
them (while the DSN is set, a streaming request also sends
`stream_options.include_usage`, which a provider that rejects the field would
refuse),
the system and user messages, the answer, and an error status with the
provider's reason when the call fails. The feature is `issue-suggestion`, the session is the issue's id (so the
sessions of an AI app group the calls of one issue), and the span also carries
the source app (`benemetrics.app.id`), the issue (`benemetrics.issue.id`) and
the attempt number. The trace id is the suggestion job's id, so the attempts of
one generation share a trace. The `source` of the call is the app's name, and
the user is the person who clicked **Suggest a fix** or **Regenerate**, or
`sweeper` when the alert sweeper queued it. The span also carries the reasoning
tokens and the finish reason the provider reports (`length` means the answer
was cut off).

Administrators see **View call** on an issue's AI card, which opens the call in
the AI app. The API finds that app from the same DSN
(`GET /api/settings/ai/tracking`, admins only; 404 when no AI app tracks the
calls). The
app's own content mode decides what is stored (see
[LLM observability](llm-observability.md#prompt-content)): with the default
`off`, the prompt and the answer are dropped at ingest. The call is sent after
it finishes, never awaited, and a send that fails is only logged, so tracking
can never fail or slow a suggestion. A DSN that is not a URL with a key and a
project is logged and ignored. Each attempt of a retried job is its own span.

## Implementation notes

- The backend uses its own client and scope (`backend/observability.ts`), never
  the global SDK, so an app that calls `Sentry.init` itself, as the E2E files
  do, does not collide with it.
- Without `Sentry.init`, the SDK keeps its current scope in one global stack,
  which concurrent requests overwrite: spans and names land on the wrong
  request. `createObservability` therefore installs an `AsyncLocalStorage`
  context strategy (`setAsyncContextStrategy` from `@sentry/core`, also a
  private API) so each request keeps its own scope.
- Requests are wrapped with Elysia's `.wrap()` (`backend/request-tracing.ts`),
  which is not documented public API (the official `@elysiajs/opentelemetry`
  uses it too). An Elysia upgrade could change it: the request tracing tests
  and E2E file `90-self-tracking` fail first.
- Blind spot: reports travel through the same ingestion this reports on. If
  ingestion is down, the errors that explain why are lost with it. Watch the
  process logs, which keep every message the reports are made from.
  A flush that fails while sending reports returns false so a reporting outage
  does not interrupt shutdown.

## E2E

`bun run test:e2e` starts an in-process capture listener and points both DSNs at
it (`e2e/self-tracking.ts`), so nothing depends on a seeded app. Each test file
fails if the backend reported an error nobody claimed: a test that provokes an
error on purpose claims it with `claimErrors(/message/, count)`. When the run
ends, `e2e/self-tracking-report.ts` prints the count, p50 and p95 of the
transactions and of each span kind. There are no thresholds: the numbers are
for reading.
