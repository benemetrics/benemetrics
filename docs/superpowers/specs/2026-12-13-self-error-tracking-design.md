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

## Non-goals

- Replay, profiling, logs or metrics of the app itself.
- Spans for NATS publishes, outgoing webhooks (alert channels) or S3 calls.
  Each is a small later addition.
- Instrumenting local PGlite (the dev fallback when `DATABASE_URL` is unset).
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
- The existing pattern for public frontend settings is a build-time variable
  listed in `PUBLIC_ENV` in `frontend/auth-env-plugin.ts`, passed to the image
  as a Docker `ARG` (see the `OIDC_*` and `NATS_WS_URL` handling in the
  `Dockerfile` and `docker-compose.yml`). The frontend DSN follows it, so
  **changing it in production means rebuilding the image**. Dev reads the
  environment at server start.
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
   the same hooks. Mounted only on `authenticatedRoutes` and `adminRoutes`, so
   exclusion is structural.
3. **The third-party `elysia-sentry` package.** An extra dependency of unknown
   maintenance, and the exclusions would still need configuring.

**Chosen: 2**, by the owner, after seeing that database spans must be hand-made
under any option.

## Design

### Environment

| Variable              | Read by                 | When                         |
| --------------------- | ----------------------- | ---------------------------- |
| `SENTRY_DSN`          | API and consumer worker | Process start (runtime)      |
| `SENTRY_DSN_FRONTEND` | SPA                     | Bundle time (build arg)      |

Create two apps in the UI: a `backend` app and a `frontend` app. Platform is
fixed per app, and the frontend app owns the source maps. The frontend DSN's
host must be reachable from a browser. The DSN's numeric project id is ignored
by the server; only the key counts.

Add both variables to `docker-compose.yml` and the Helm chart (backend and
consumer deployments for `SENTRY_DSN`; the image build for the frontend one),
and add `SENTRY_DSN_FRONTEND` to the `Dockerfile` `ARG`s and `PUBLIC_ENV`.

### Backend and consumer

- Initialise the SDK first thing in `backend/index.ts` and
  `backend/consumer-entry.ts`, only when `SENTRY_DSN` is set. The SDK's default
  integrations report uncaught exceptions and unhandled rejections.
- The Elysia plugin (mounted on `authenticatedRoutes` and `adminRoutes`):
  - starts a span per request, continued from the incoming `sentry-trace` and
    `baggage` headers;
  - names the transaction `METHOD /api/apps/:id` from the route pattern, never
    from the URL;
  - on a 5xx, calls `captureException` and marks the span failed;
  - does nothing when the SDK is not initialised.
- The `.onError` in `backend/index.ts` covers the rest of the app (including
  public routes). Its 500 branch reports the error. The 4xx and the unique and
  foreign-key 409 branches do not.
- Background work reports instead of only logging: the alert sweeper, the
  metrics scraper, the issue cleanup cron and the consumer loops
  (`backend/alerting/sweeper.ts`, `backend/domain/prometheus.ts`,
  `backend/index.ts`, `backend/consumer.ts`, `backend/nats.ts`,
  `backend/domain/ingest.ts`). Each `console.error` that means a real failure
  also calls `captureException`. These create no spans.

### Database spans

Every span below uses `onlyIfParent: true`, so a query outside a traced request
(ingestion, the consumer, the sweeper) creates no span and no transaction.

- **Postgres:** wrap the Bun SQL client once in `db/index.ts`, so no DAO is
  touched. One span per query, op `db.query`, name the SQL text with no
  parameter values. A `db.transaction` is a parent span with its queries nested
  inside. This depends on Bun's `unsafe` and `begin` being interceptable; the
  first step is a short spike to confirm it. If transactions cannot be
  intercepted, say so and time at a coarser boundary rather than guess. PGlite
  is left alone.
- **ClickHouse:** one span in `withChRetry` (`clickhouse/client.ts`), so every
  query is covered. A retry is its own span, so retries and the circuit breaker
  are visible.
- **Redis cache:** one span around the reads in `cached()` (`backend/cache.ts`),
  with the hit or miss recorded as data.

### Frontend

- Initialise `@sentry/react` in `frontend/main.tsx` before rendering, only when
  `SENTRY_DSN_FRONTEND` is set.
- Use the react-router v7 browser tracing integration so transactions are named
  by route pattern.
- Attach trace headers only to requests to the app's own `/api`
  (`tracePropagationTargets`).
- Wrap the app in the SDK's error boundary so a render error is reported and
  the user still sees a fallback.

### Docs

Add `docs/features/self-tracking.md`: what is reported, the two variables, the
rebuild requirement for the frontend DSN, and the blind spot below. Link it
from the apps feature doc.

## Known limit

If ingestion itself is down, the errors it would have reported are lost.
Self-tracking cannot see its own outage. This is inherent and goes in the docs.

## Decided by the owner

- `@sentry/react` for the frontend.
- Two DSNs, two apps.
- No env var, no sending.
- Performance traces as well as errors, but not on every endpoint.
- Option 2 (our own Elysia plugin), with Postgres, ClickHouse and Redis cache
  spans.

## Calls made on the owner's behalf (to check)

- 5xx only; 409 conflicts and other 4xx are not errors.
- The frontend DSN is baked in at build time, like the OIDC settings.
- 100% sampling, no env var.
- The excluded route list above, and no spans for NATS, webhooks or S3.
- PGlite is not instrumented.

## Left to the builder

- Where the init and the plugin live, and the file names.
- The `environment` and `release` tags on the SDKs.
- Whether to upgrade `@sentry/bun` past `^8` if a needed API is missing.
- How to test: the e2e tests already point `@sentry/bun` at a local listener;
  a unit test can use a capturing transport. Required: an ingestion request
  makes no transaction; a traced route's span is named by pattern; a 5xx is
  reported and a 4xx is not; a database query inside a request is a child span
  and one outside is not; an unset DSN sends nothing.
