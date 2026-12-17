# Self error tracking and tracing

## Intent

The owner wants to see the errors and the performance of Benemetrics itself, in
Benemetrics. The app already ingests Sentry SDK traffic, so it can be its own
customer: create an app in the UI, copy its DSN into an environment variable,
restart, and the backend, the consumer worker and the frontend report to it.

No ingestion change is needed. `POST /api/:id/envelope/` already accepts any
Sentry SDK. This work wires SDKs into the app's own processes.

## Goals

- Errors from all three processes show up as issues: the API, the consumer
  worker, and the SPA in the browser.
- Performance traces for the UI-facing API, with the time spent in Postgres,
  ClickHouse and the Redis cache visible inside each trace.
- Frontend and backend traces link through the `sentry-trace` header.
- With a DSN variable unset, that SDK is never initialised and sends nothing.
- The E2E suite runs with self-tracking on. A file fails if the app reported an
  error nobody claimed, and the run prints performance numbers from the traces.

## Non-goals

- Replay, profiling, logs or metrics of the app itself.
- Spans for outgoing webhooks (alert channels) and for the boot-time S3
  lifecycle client in `backend/s3-ttl.ts`.
- Spans for consuming a NATS message. A consumer span would be a transaction
  whose envelope is consumed in turn: the feedback loop again.
- Performance thresholds that fail the E2E run. The numbers are reported only.
- Sampling controls. Both sides sample at 100%: this is an internal app with
  low traffic. Inline the value; do not add an env var.
- Reporting 4xx. Only server failures are errors.

## Anti-goals

These make the work a failure even if it appears to work:

- **A feedback loop.** Ingestion requests must never produce a transaction: a
  transaction is sent as an envelope, which is an ingestion request, which would
  produce another transaction. No span may be created for the public routes
  (`/api/:id/envelope/`, `/store/`, `/otlp/v1/traces`, `/logs`), the source map
  upload routes, flag evaluation and its stream, or static assets. A test must
  prove an ingestion request creates no transaction.
- Code that costs anything, or can throw, when the DSN is unset.
- Telemetry failures that break a request. The SDK sending to a dead endpoint
  must never surface to a user.
- Raw URLs as transaction names. Every app id would become its own group.

## Constraints

- Follow `AGENTS.md`: TDD, minimal code, no wrapper functions that only call
  one function, no single-use constants, one query per database per route.
- Public frontend settings are runtime values: `renderPage` in
  `frontend/server.tsx` reads them from the API process's environment on every
  request and writes them into `<meta data-oidc>` tags, which
  `frontend/src/lib/auth-env.ts` reads in the browser. The frontend DSN follows
  that path, so it is a plain runtime variable with no image rebuild.
- `@sentry/bun` is already a root dependency (`^8`, used by the e2e tests).
  The frontend gets `@sentry/react`.
- Elysia catches handler errors before the SDK sees them, so the SDK's own
  uncaught-exception handling does not cover request handlers.

## Approaches

Backend request tracing, three ways:

1. **SDK auto-instrumentation plus a sampler that drops ingestion URLs.** Least
   code. Transaction names would be raw URLs. It is unconfirmed that
   `@sentry/bun` 8 wraps the `routes: { "/api/*": ... }` handler this app uses.
   An `onError` capture is still needed. And it gives no database spans either,
   because Bun's SQL client is not auto-instrumented.
2. **A small Elysia plugin we write.** A span per request, continuing the
   incoming `sentry-trace`, named by route pattern, reporting 5xx errors from
   the same hooks. The spike changed how it is mounted: see Spike results.
3. **The third-party `elysia-sentry` package.** An extra dependency of unknown
   maintenance, and the exclusions would still need configuring.

**Chosen: 2**, by the owner, after seeing that database spans must be hand-made
under any option.

## Spike results

Run on 2026-12-17 against `@sentry/bun` 8.55.2, Elysia 1.4.30, Bun 1.4.5 and
the compose Postgres. The throwaway code was deleted; these are the findings.

- **Auto-instrumentation is out.** `@sentry/bun` 8 wraps only the `fetch`
  option of `Bun.serve`, so option 1 would have missed requests anyway.
- **Context survives awaits.** The active span follows the request across
  `await`s in Bun, and `onlyIfParent: true` creates no span and no transaction
  for a call made outside a request.
- **Mounting changed.** An Elysia plugin cannot wrap a request in a span: hooks
  are separate callbacks, and setting context inside one (`enterWith`) leaks
  into the caller's later requests, which would let a public request inherit
  another request's span. What works is `.wrap()`, Elysia's higher-order hook
  around the whole fetch. It is marked private in Elysia's source and it is
  app-wide, not scoped to a plugin. So the exclusion is no longer structural by
  mounting. It is derived instead: the wrapper starts a span only for `/api`
  requests that match none of the public plugins' own `routes` (matched with
  `URLPattern`, which shares Elysia's `:param` syntax). The list comes from the
  plugins, never hand-maintained. Under concurrent requests on a real
  `Bun.serve`, authed requests got transactions with every nested span, including
  queries in `resolve`, and public ones got none.
- **Naming and errors.** A scoped `onAfterHandle` renames the root span from the
  route pattern (`GET /api/apps/:id`), so every app id lands in one group. A
  scoped `onError` captures the exception inside the span. Hooks only apply to
  routes registered after them.
- **Postgres works.** A `Proxy` around the Bun SQL client passed to
  `drizzle({ client })` intercepts `unsafe`, `begin` and `savepoint`. A
  transaction is a parent span with its queries inside, savepoints nest, the
  SQL text is parameterized, and a query outside a request makes no span.
  `db.$client.reserve()` (used for migrations) must pass through untouched.
- **A second SDK would break the E2E helper.** `initSentryForTest` calls the
  global `Sentry.init` in every test file, which redirects everything to that
  file's DSN. A private client (`new BunClient` plus its own `Scope`, never made
  global) kept sending to its own DSN while a global init pointed elsewhere.
  So self-tracking holds a private client and scope, and reports through that
  scope. It does not use the global SDK.
- **Master changed three assumptions.** PGlite is gone (E2E runs on real
  Postgres, so no PGlite wrapper); the frontend DSN is a runtime value; and
  there is a `backend/jobs` queue to report failures from.

## Design

### Environment

| Variable              | Read by                                   | When                  |
| --------------------- | ----------------------------------------- | --------------------- |
| `SENTRY_DSN`          | API and consumer worker                   | Process start         |
| `SENTRY_DSN_FRONTEND` | API process, which renders it into a tag  | Every page request    |

Create two apps in the UI: a `backend` app and a `frontend` app. Platform is
fixed per app, and the frontend app owns the source maps. The frontend DSN's
host must be reachable from a browser. The DSN's numeric project id is ignored
by the server; only the key counts.

Add both variables to `docker-compose.yml` and the Helm chart: `SENTRY_DSN` on
the backend and consumer deployments, `SENTRY_DSN_FRONTEND` on the backend
deployment only. The frontend DSN goes into the `config` of `renderPage` and
the SPA reads it like the OIDC settings.

### Backend and consumer

- Create the private client and scope first thing in `backend/index.ts` and
  `backend/consumer-entry.ts`, only when `SENTRY_DSN` is set (see Spike
  results). Because the global SDK is not used, uncaught exceptions and
  unhandled rejections need their own `process` handlers that report through
  the private scope.
- The request wrapper (`.wrap()` on the root app, see Spike results):
  - starts a span for `/api` requests that match no public route, continued
    from the incoming `sentry-trace` and `baggage` headers;
  - names the transaction `METHOD /api/apps/:id` from the route pattern in a
    scoped `onAfterHandle`, never from the URL;
  - on a 5xx, a scoped `onError` reports the exception inside the span;
  - does nothing when self-tracking is off.
- The `.onError` in `backend/index.ts` still covers the public routes, which
  have no span. Its 500 branch reports the error. The 4xx and the unique and
  foreign-key 409 branches do not.
- Background work reports instead of only logging: the job queue
  (`backend/jobs/index.ts`), the alert sweeper and evaluation
  (`backend/alerting/`), the metrics scraper (`backend/domain/prometheus.ts`),
  and the consumer loops (`backend/consumer.ts`, `backend/nats.ts`,
  `backend/domain/ingest.ts`). Each `console.error` that means a real failure
  also reports through the private scope. These create no spans.

### Child spans

Every span below is a child of the request's root span, so one request is one
trace holding the Postgres, ClickHouse, Redis, NATS and S3 work it did, nested
by who called whom. Each kind has its own `op` (following Sentry's conventions,
for example `db` with a `db.system` tag, `cache.get`, `queue.publish`), so the
trace and the E2E report can tell them apart.

Every span uses `onlyIfParent: true`, so a call outside a traced request
(ingestion, the consumer, the sweeper) creates no span and no transaction.
Work in the consumer process is a separate process and is not part of the
request's trace.

- **Postgres:** wrap the Bun SQL client once in `db/index.ts` with the `Proxy`
  the spike proved, so no DAO is touched. One span per query, op `db.query`,
  named by the SQL text with no parameter values. A transaction is a parent
  span with its queries nested inside. Migrations keep using the unwrapped
  reserved connection.
- **ClickHouse:** one span in `withChRetry` (`clickhouse/client.ts`), so every
  query is covered. A retry is its own span, so retries and the circuit breaker
  are visible.
- **Redis cache:** one span around the reads in `cached()` (`backend/cache.ts`),
  with the hit or miss recorded as data.
- **NATS:** one span per publish through `natsStream` (`backend/nats.ts`).
- **S3:** one span around the object-store client used for replays and source
  maps (`backend/object-store.ts`, Bun's `S3Client`).

### E2E

The suite already runs the API and the consumer in one process against real
Postgres (a database per file), NATS, ClickHouse, Redis and S3. Self-tracking
rides on that, always on, with no opt-in flag:

- The preload starts a small in-process HTTP listener that records Sentry
  envelopes, and points `SENTRY_DSN` and `SENTRY_DSN_FRONTEND` at it before any
  backend module loads. The backend and the SPA (in the WebView UI tests) report
  to it like real SDKs. The private client keeps this working when a test file
  calls the global `Sentry.init` with its own DSN. Nothing goes through ingestion, NATS or ClickHouse, so
  the suite's shared streams and counts are untouched.
- **Zero errors.** At the end of each file, any recorded error event that no
  test claimed fails the file. A test that provokes an error on purpose
  (several files provoke 5xx or watch `console.error`) claims it with a small
  helper, naming how many it expects or a matcher. An unclaimed error fails the
  file; a claim that matches nothing fails it too.
- **Performance numbers.** At the end of the run, print per transaction name,
  and per span kind (Postgres, ClickHouse, Redis cache, NATS, S3): count, p50
  and p95. Report only; no thresholds.
- The listener and the claim helper live in `e2e/`, not in `backend/`.

### Frontend

- Initialise `@sentry/react` in `frontend/main.tsx` before hydrating, only when
  the DSN tag is present. The server render in `frontend/server.tsx` never
  initialises it.
- Use the react-router v7 browser tracing integration so transactions are named
  by route pattern.
- Attach trace headers only to requests to the app's own `/api`
  (`tracePropagationTargets`).
- Wrap the app in the SDK's error boundary so a render error is reported and
  the user still sees a fallback.

### Docs

Add `docs/features/self-tracking.md`: what is reported, the two variables, and
the blind spot below. Link it from the apps feature doc.

## Known limit

If ingestion itself is down, the errors it would have reported are lost.
Self-tracking cannot see its own outage. This is inherent and goes in the docs.

## Decided by the owner

- `@sentry/react` for the frontend.
- Two DSNs, two apps.
- No env var, no sending.
- Performance traces as well as errors, but not on every endpoint.
- Option 2 (our own code rather than auto-instrumentation), with Postgres,
  ClickHouse, Redis cache, NATS and S3 spans. The spike changed its mounting
  from per-plugin to a derived filter on `.wrap()`; this needs the owner's
  confirmation.
- E2E runs with self-tracking, through an in-process capture listener (not real
  self-ingestion), failing a file on unclaimed errors and reporting performance.

## Calls made on the owner's behalf (to check)

- 5xx only; 409 conflicts and other 4xx are not errors.
- The frontend DSN is a runtime variable, like the OIDC settings.
- 100% sampling, no env var.
- The excluded route list above, and no spans for webhooks, the boot-time S3
  client or NATS consumption.
- E2E reports performance and never fails on it; always on, no flag.
- The claim helper fails a file on an unmatched claim as well as an unclaimed
  error.

## Left to the builder

- Where the init and the wrapper live, and the file names.
- The `environment` and `release` tags on the SDKs.
- Whether to upgrade `@sentry/bun` past `^8` if a needed API is missing.
- How to test: the e2e tests already point `@sentry/bun` at a local listener;
  a unit test can use a capturing transport. Required: an ingestion request
  makes no transaction; a traced route's span is named by pattern; a 5xx is
  reported and a 4xx is not; a database query inside a request is a child span
  and one outside is not; an unset DSN sends nothing. And, per span kind
  (Postgres, a Postgres transaction, ClickHouse, Redis cache, NATS publish,
  S3), a request that does that work yields one trace whose child spans carry
  that kind's `op` and share the root span's trace id. The spike proved the
  mechanism for Postgres only; the other four wrappers use the same context
  and still need this test.
