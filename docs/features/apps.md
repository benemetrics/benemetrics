# Apps

An app is one thing that sends telemetry: a web frontend, a backend service,
a mobile app, or a log/metrics source. It belongs to exactly one project, and
everything it sends (events, issues, metrics, replays, alert rules) is scoped
to it.

Benemetrics can report its own errors to one of its apps: see [self-tracking.md](self-tracking.md).

## What an app is

| Field       | Notes                                                                                  |
| ----------- | -------------------------------------------------------------------------------------- |
| `name`      | Free text, trimmed, 1–200 characters. `PATCH /api/apps/:id` always sends it. |
| `platform`  | `frontend`, `backend`, `mobile` or `service`. Fixed at creation; a change is rejected. |
| `allowedOrigins` | The origins a browser may call the key's routes from (see Sending data). Empty at creation; only a `frontend` app may list any. `PATCH` changes it with the name. |
| `repoUrl`, `repoBranch` | The app's source repository, `https://host/owner/repo` (no credentials, query, fragment or extra segments, 255 characters at most) and a branch (no whitespace or `..`, 255 characters at most). Both `null` until an admin sets them in the Settings tab with `PUT /api/apps/:id/repository` (both fields, each `null` to clear; admins only, so `PATCH /api/apps/:id` refuses them). Anyone who can read the app reads them. The AI card links the files of a suggestion with them. |
| `publicKey` | The DSN key: a uuid, shown as 32 hex characters without dashes. Rotatable.             |
| `service`   | A service app's own state (below); `null` for the other platforms.                     |

The platform decides what the UI shows: `service` apps get **Log setup** and
**Metrics setup** tabs; `ai` apps get **Traces**; the others, `ai` included, get **Releases**. Admins of every platform
also get an **API** tab for the API key (non-admins never see it or request the
key) and a **Settings** tab. Settings holds the repository URL
and branch, the app's AI suggestion settings and, on an SDK app, the source map token (create or rotate it; the
value is shown once). The app header loads neither. An SDK app's header has two
tabs on its ingest line: its "Sentry DSN" or its OpenTelemetry URLs (traces and
metrics, `/api/1/otlp/v1/<signal>?sentry_key=<key>`). A service app's header
lists its OpenTelemetry URLs for traces, metrics and logs, with no tabs; the
custom log URL (`/api/1/logs`) is only in the log setup's generated config.
A tab the platform or the user lacks, opened by URL (say
`/log-setup` on a frontend app, or `/api` as a non-admin), redirects to the app's issues.

Creating an app also creates its platform's default metric cards for the
Performance tab, in the same statement (a service app gets none). See
[Performance metrics](performance-metrics.md).

### Platform state

`apps` holds only what every platform shares. Each platform's own state lives
in its own table, so platforms grow independently. Service apps have
`app_services`:

| Field          | Notes                                                                                          |
| -------------- | ---------------------------------------------------------------------------------------------- |
| `logConfig`    | How log lines are parsed and mapped (log setup). `null`: logs are rejected until one is saved. |

The row is created by the first save. Its foreign key carries the platform,
and a check pins it to `service`, so the database itself refuses a log
setup for any other app. The API answers such a save with a 409 (foreign
key violated); the frontend only offers this setup on service apps. And
`POST /api/:id/logs` rejects the keys of non-service apps with a 400: only
a service app can have a log setup, so the missing setup is the one check.

SDK apps (`frontend`, `backend`, `mobile`) have `app_sdks`, which holds the
source map upload token:

| Field         | Notes                                                                    |
| ------------- | ------------------------------------------------------------------------ |
| `tokenHash`   | SHA-256 of the token; the raw token is shown once, when it is rotated.   |
| `tokenPrefix` | The first 8 characters, shown in the UI to tell tokens apart.            |
| `lastUsedAt`  | The last upload that used it, at minute resolution. Reset by a rotation. |

The row is created by the first rotation, and an upload inserts the app's
source maps from it. A check pins its platform to the SDK platforms, so a
service app never has one and takes no source maps; rotating a service
app's token is a 400.

AI apps (`ai`) have `app_ai`, which holds `aiConfig`: the prompt content
mode and the redaction patterns (see
[LLM observability](llm-observability.md)). The row is created by the first
`PUT /api/apps/:appId/ai-config`, which only an admin can call (403 otherwise); its foreign key carries the platform and a
check pins it to `ai`. Without a row the app stores no prompt content. Calls are priced by the
built-in list, never per app. An AI app takes no source maps, so rotating its token is a 400.

### API key

Any app can have one **API key**, which lets a script read that app's metrics,
crash-free figures and releases ([API keys](api-keys.md)). It is created, rotated and revoked by
administrators (`/api/apps/:appId/query-key`); only its SHA-256 hash and prefix
are stored, and the key itself is shown once. A rotation or revocation applies
at once; the key of a deleted app may answer until its cache entry expires, up
to 300 s, like the ingest key.

## Access

There are no per-app grants. A user can read an app when they can read its
project, and write to it when they can write to the project. Creating an app
is a project write. Without write access the app's write actions (edit, delete, key rotation,
issue status, alert rules, log and metrics setup) are hidden; an alert rule's
switch stays visible, disabled, since it shows whether the rule is on. The
backend enforces the same rule.

## AI suggestions

Admins with write access to the project see an **AI** card in the app's
**Settings** tab, below the repository. Its **Suggestions** part holds the
app's daily suggestion limit, optional automatic generation threshold and the
switch that sends source code to the AI; an AI app's card also holds its
**Prompt content** (the content mode and the redactions). The whole card has
one **Save**: it writes the suggestions, and for an AI app the prompt content
too. The repository used to link code is in the same tab.
The model connection is global, in **Settings → Integrations**. See
[AI fix suggestions](issue-ai-suggestion.md).

## Sending data

The DSN public key alone identifies the app; the numeric project id in the DSN
path exists only because Sentry SDKs require one and is ignored. Keys are
matched case-insensitively. An unknown or malformed key gets a 401.

The key is accepted in three places, the same for ingest and flag
evaluation:

- `X-Sentry-Auth: Sentry sentry_key=<key>`, the Sentry SDK header.
- The `sentry_key` query parameter, which browser SDKs and the flag event
  stream use (`EventSource` cannot set headers).
- `X-Glitchlog-Key: <key>`, which the Vector log sink sends.

The ingest endpoints are served by the **ingest API**, a process of its own
(`benemetrics-ingest`) that scales apart from the UI, at `ingest.<UI host>`:
the DSN the UI shows is `https://<key>@ingest.<UI host>/1`, and the OTLP URLs
use the same host. The UI host serves none of these routes. A deployment must
resolve `ingest.<UI host>` to the same ingress and certificate (a wildcard
certificate, or one more name on it); the Helm chart routes it to the ingest
Service. A DSN issued before the split still points at the UI host and stops
working until the SDK is given the new one. Locally (`bun run dev`, the
compose files) the ingest API listens on port 31338 beside the UI's 31337, so
`ingest.localhost:31337` shown by the UI does not reach it: use
`http://<key>@localhost:31338/1`.

| Endpoint                       | What it takes                                                                  |
| ------------------------------ | ------------------------------------------------------------------------------ |
| `POST /api/:id/envelope/`      | Sentry SDK envelopes: events, transactions, spans, sessions, replays, feedback |
| `POST /api/:id/store/`         | A single legacy Sentry event (must be a JSON object)                           |
| `POST /api/:id/otlp/v1/traces` | OTLP traces over HTTP, JSON or protobuf (`Content-Type: application/x-protobuf`), stored as transactions; a span that failed (status error, or an `exception` event) also raises an issue, on every platform; the resource's `service.version` and `deployment.environment` become the release and environment |
| `POST /api/:id/otlp/v1/metrics` | OTLP/JSON metrics (see Performance metrics)                                   |
| `POST /api/:id/otlp/v1/logs`   | OTLP/JSON logs, service apps only: one log event per record, no log setup needed |
| `POST /api/:id/logs`           | Newline-separated log lines, run through the app's log setup                   |
| `POST /api/:id/metrics`        | Prometheus text exposition, service apps only (see Performance metrics)        |
| `POST /api/:id/llm/scores`     | A score for a model call, for AI apps only ([LLM observability](llm-observability.md#scores)) |

A browser may call the routes a key authenticates (the ingest endpoints above,
`POST /api/benemetrics/flags/track` and the OFREP routes under `/ofrep/v1/`,
the event stream included) only from an origin its app lists. A frontend app
keeps that list in **Allowed origins** (its edit form, one origin per line, up
to 50): each is a scheme, host and port as the browser writes it in the
`Origin` header, such as `https://shop.example` or `http://localhost:3000`.
No path, no trailing slash, no wildcard, and `http` or `https` only. The form
turns an address you paste into its origin; the API refuses anything that is
not one.

Every `OPTIONS` preflight on those routes is answered the same way, whatever
its origin or key: `204`, `Access-Control-Allow-Origin: *`, `GET, POST,
OPTIONS`, the headers the browser asked for and a day's `Max-Age`. It looks up
no app. The list applies to the request itself: one whose `Origin` is on it is
answered with `Access-Control-Allow-Origin` set to that origin, `Vary: Origin`
and `Access-Control-Expose-Headers: *`, errors included. Every other answer
carries no CORS headers, so the page cannot read it: an origin not on the
list, an app with an empty list (every new app starts with one), an app of
another platform (the database refuses origins on them), an unknown key, and
the UI's API and CLI upload routes, which are not preflighted either. No
credentials are allowed, since the key travels in the request.

The list is what a browser lets a page read, not authentication or a filter on
what is stored. The preflight lets the page's request through, so a page on
another origin can still send an event with a public key; it just cannot see
the answer. A script outside a browser can send events with it anyway.

Ingest waits for JetStream to acknowledge the event, live notification, and
any extracted metric samples before returning success. Messages are batched
for up to 100 ms and split at the broker's payload limit; a single row larger
than that limit receives 413. A publish failure receives 503. The subjects
are published separately, so a failed request can have partially published
data and a retry can produce duplicates.

Defaults for the size limits are listed below. Each can be overridden with an
`INGEST_MAX_*` environment variable (set on the ingest API):

- Envelope body: 1 MiB; 4 MiB decompressed; 20 MiB for replay envelopes.
- Items per envelope or log batch: 100, or 500 with replays.
  The Vector config the Log setup page generates batches within these
  (100 lines, 1,000,000 bytes): a rejected batch is dropped, not retried.
- OTLP body: 4 MiB, 1000 spans, 1000 metric samples, 100 log records.

### OTLP over gRPC

`TraceService/Export` is also served over gRPC, on its own cleartext HTTP/2
listener of the ingest API (`OTLP_GRPC_PORT`, default 4317; `0` turns it off). TLS is the
ingress's job, as for the HTTP port. gRPC has no query string, so the DSN key
travels as call metadata: `x-glitchlog-key`, or `x-sentry-auth` with
`sentry_key=<key>`. A trace is stored exactly as the HTTP route stores it (the
same `ingestOtlpTraces`, so the same limits), and the response is the empty
`ExportTraceServiceResponse`. Failures use the gRPC statuses the HTTP route
answers with 400, 401, 413 and 503: `INVALID_ARGUMENT` (3),
`UNAUTHENTICATED` (16), `RESOURCE_EXHAUSTED` (8) and `UNAVAILABLE` (14);
anything else is `INTERNAL` (13). Any other method (logs, metrics services) is
`UNIMPLEMENTED` (12). Only unary calls with one message are read; there is no
streaming.

The listener is a Bun `node:http2` server. It was checked against curl and a
Bun client, which both read the trailers carrying `grpc-status`; it has not been
checked against the OpenTelemetry SDK exporters' own gRPC libraries.

Every SDK `event` item becomes an issue occurrence whatever its level, as in
Sentry, grouped by fingerprint into an issue. Fingerprints are capped at 500
characters. Log lines differ, see below. An event id (envelope header,
event, span and check-in ids, OTLP span ids) that is present but not a string
of 1 to 64 characters answers 400; a missing one is replaced with a random id.
An event whose `user` fields, `fingerprint`, or a session's `release` and
aggregate counts have the wrong type answers 400 (a user `id` may be a number);
the schemas in `protocol/sentry.ts` are the only place those types are checked.
A log line is the exception: an id it maps that is not valid is dropped and the line gets a random one.

### Log setup

A log line is parsed with the app's format, then mapped onto a fixed set of
event fields: `message` (required), `level` (defaults to `error`),
`timestamp` (defaults to receipt time), `event_id`, `environment`,
`release`, `user`, `tags.service`, `tags.host`, `culprit`, `logger`,
`trace_id` and `span_id`.

- **Formats:** `json` (nested keys are flattened to `a.b`), `logfmt`, or
  `regex` with named groups like `(?<msg>.*)`.
- **Mappings:** each target takes a source field, a constant, or an
  expression like `${svc}: ${body}`, optionally coerced (`level`,
  `timestamp`, `number`, `boolean`, `lowercase`).
- **Unmapped fields:** dropped, or kept under `extra` with `preserve`.
- **At most 100 mappings:** the UI writes one per event field.
- **One event per line:** each line is stored as its own event, so the
  Events tab lists every line with its own level. The response is
  `{ ids: [...] }`, one id per stored line.
- **Issues from `warning` up:** only `warning`, `error` and `fatal` lines
  become issues; `info` and `debug` lines are events only. A line with no
  level mapped defaults to `error`. Without an exception, a line groups by
  its message text, so lines whose text varies (ids, durations) open separate
  issues unless a fingerprint is mapped.
- **No saved setup:** `POST /logs` answers 400 ("Logs need a service app
  with a saved log setup") until
  one is saved; the field names of a log are the app's own, so there is no
  mapping to fall back on. Saving takes effect on the next push. OTLP logs
  need no setup: the severity number picks the level (1-8 `debug`, 9-12
  `info`, 13-16 `warning`, 17-20 `error`, 21-24 `fatal`; none is `info`), the
  body is the message (a non-string body is its JSON), the time is
  `timeUnixNano`, and resource and record attributes are tags (`service.name`
  and `host.name` also fill `service` and `host`). A record with no body is
  skipped.
- **Bad lines:** a line that fails to parse or map is skipped. The batch is
  rejected (400) only when no line survives.

Regex patterns run on a linear-time engine (Rust's `regex` via WASM), in
ingest and in the browser preview alike. They are capped at 256 characters.
**Not supported:** lookarounds (`(?=…)`, `(?<=…)`) and backreferences
(`\1`); saving such a pattern is a 400. An empty pattern means the
default:

```
^(?<ts>\S+ \S+) \[(?<level>\w+)\] (?<svc>[\w-]+): (?<body>.*)$
```

The app and its log setup are cached for up to 300 s; saving the log setup,
rotating the key or deleting the app takes effect at once.

### Metrics setup (push)

The tab holds no settings: it shows how a service pushes metrics to the app.
`POST /api/:id/metrics` takes the Prometheus text exposition format, and
`POST /api/:id/otlp/v1/metrics` takes OTLP/JSON (any app may use it; an SDK
app finds both OTLP URLs in the **OpenTelemetry** tab of its header). See
[Performance metrics](performance-metrics.md) for what each keeps and drops.
The backend never fetches a metrics URL; the Prometheus scraper of earlier
versions is gone, and its saved targets were dropped by a migration.

## Lifecycle

- **Rotate key:** the old key stops working immediately; SDKs must be
  updated.
- **Delete:** marks the app inactive, hides it from the `active_apps` view,
  and invalidates its cached credentials. A queued job removes its issues and
  source maps in pages, deletes their bodies, and finally deletes the app row;
  its platform setup, token and alert rules then cascade. Foreign keys keep the
  issue and source-map rows attached until cleanup. Stored telemetry is kept
  until retention expires it unless an explicit purge is requested.
- **Delete with `purge=true`:** a background job deletes the app's events,
  metrics, issue events and replays after `APP_PURGE_DELAY_MS`
  (default 1 hour). The delay lets events already in flight land first.
  The route queues it with the delete, from the deleted row: the purge is
  asked with the delete, and a repeat, an unknown id or another project's
  app deletes nothing and queues nothing. Each purge is a ClickHouse
  mutation, so no request may queue one for an app it did not delete. An
  app deleted without a purge keeps its data until retention expires it.
  Deleting a project with `purge=true`
  queues one purge of the whole project instead
  ([projects.md](projects.md#lifecycle)).
- **How the delete runs:** one statement marks the app inactive and queues
  `app.delete` with its app and project IDs; an explicit purge is queued in
  the same statement. A repeat queues nothing. The route invalidates the
  app's credential and access caches after commit. The job deletes issues and
  source-map rows in pages of 1000, removes the bodies and finally deletes
  the inactive app row. Nothing locks an app: an issue or source map inserted
  while the app is being deleted makes the final delete fail on its foreign key,
  and the job retries and removes it. Once the final app is gone, its job
  also removes an inactive project whose other children have been removed.
  A failure retries the job; upload chunks expire through bucket lifecycle.
- **Duplicate project:** copies app names and platforms only. New keys are
  generated, and log setup, metrics setup, rules and data are not copied.
  This is by design: a duplicate starts unconfigured.

## Implementation notes

The code carries no comments; the reasons behind its less obvious choices
live here.

### Request input

- `backend/arktype-config.ts` must be the first import of every entry point
  (the server and the test preload). ArkType reads its config only when the
  `arktype` module first loads, and the config makes every schema drop
  undeclared keys. Routes spread validated bodies into rows, so without it a
  new app's body could carry its own `projectId` or `publicKey`.
- The `/:appId` group's params schema uses `"+": "ignore"`: nested routes add
  their own path params, and ArkType cannot delete keys from Bun's router
  params object.
- `PATCH /api/apps/:id` rejects undeclared keys outright, so a platform change
  is an error instead of being silently dropped.

### Storage

- `apps` checks `platform` against the four platforms and has a unique
  `(id, platform)`, the target of each platform table's foreign key. Its
  project foreign key keeps the project until its queued deletion removes the
  apps. `app_services` carries the platform in its key, pinned to
  `service` by a check, so the database itself refuses setup for other apps.
  The setup routes have no platform check of their own: the foreign key
  violation is their 409, like every foreign key violation.
- `app_sdks` does the same for the SDK platforms. Its row has no single
  platform to default to, so the rotation copies it from `apps` in one
  `insert … select` that skips service apps. The same statement reads the
  app, so no app (404) and a service app (400) need no second query.
- Source maps live in the S3 bucket (`benemetrics` by default; S3 is
  required), not in Postgres. A `source_maps` row holds a map's identity
  (release, dist, filename, debug ID) and the SHA-256 of its body, stored
  at `sourcemaps/<appId>/<checksum>`. A body unchanged across releases is
  stored once, and the parsed-map cache keys on the object, which never
  changes: a re-upload with another body names another object. An
  assemble stores every body, then the bundle's rows in one statement
  (the last map wins a repeated identity, as one statement cannot update
  a row twice). When a map has `sourcesContent`, the original files are also
  stored as one JSON blob at `sourcemaps/<appId>/<sha256>.sources`, its
  checksum in `source_maps.sources_checksum`, and symbolication copies that
  checksum onto each frame it resolves (removing any a client sent). Only the AI
  reads these blobs; see [AI fix suggestions](issue-ai-suggestion.md).
- Symbolication reads only the maps an event's frames can use, newest
  first and at most 200: those of its debug IDs, and the release's maps
  whose file, minus `.map`, has the basename of a frame's file or of its
  URL path (a query string stays in the first, not the second). Every way
  a frame matches a map by name (its URL, `~/path`, its basename) is one of
  those, so the filter drops no candidate; a release holds any number of
  maps.
- Upload chunks go to `sourcemaps/chunks/<appId>/<sha1>`; the assemble
  accepts only SHA-1 names, since each names a key. They stay until the
  bucket lifecycle expires them after a day (S3's shortest), as the CLI
  assembles again after an "ok" and that call must find them too.
  `setBucketTtl` (`backend/s3-ttl.ts`) writes the whole lifecycle: that
  chunk rule always, and a `replays/` rule for the events TTL (none for a
  zero amount). Source map bodies never expire; they go with their app.
  The server sets the lifecycle at boot from the events TTL, so a new
  bucket gets both rules, and again on every retention save. The boot call
  runs in the background and tries again every five seconds for five minutes
  (`setBucketTtlWhenReady`), because the Helm chart creates the bucket in a
  post-install hook, after the API has started. Past that it logs the failure,
  and the next retention save applies the lifecycle.
- Upload requests resolve their token through the cache under
  `keys.apps.byToken(tokenHash)`, and a rotation forgets the old hash's root.
  `lastUsedAt` is
  written in the background, at most once a minute, so no upload request
  waits on it.
- Event-store reads pass the app's `projectId`: it is the prefix of the
  ClickHouse sort key.
- Only a delete that removed the app queues its purge: a repeat queues
  none. A purge that runs twice (a retried job) deletes nothing more: the
  deletes are idempotent.
- `purgeApp` deletes with `ALTER TABLE … DELETE`, a background mutation,
  never a lightweight `DELETE`: `benemetrics_events` and
  `benemetrics_metrics` carry the `releases` projection, a lightweight
  delete that removes every row of a part drops the part's projection, and
  ClickHouse never merges parts whose projections differ, so parts pile up
  and every later delete slows. The mutation rewrites the parts it touches,
  and a part left empty is removed. The tables keep lightweight deletes
  refused (the default `lightweight_mutation_projection_mode`).

### Ingest

- Payloads are checked once, where they enter, against the arktype schemas in
  `backend/protocol/sentry.ts` (`parseEnvelope` for each `event`, `transaction`,
  `session`, `sessions`, `span`, `check_in` and `replay_event` item,
  `/store/`, and each mapped log record). A payload that breaks its schema
  answers 400 with the schema's message, and nothing of the envelope is stored.
  A schema declares only the fields ingestion reads, so other keys are stored
  as sent, and a field an SDK may send as `null` accepts it. Past that point the
  items are typed (`ParsedItem`), so the issue, metric and replay code reads
  fields without re-checking them. Item types with no schema (attachments,
  profiles, feedback, `replay_recording`) are stored as sent.
- OTLP/JSON bodies (traces, metrics, logs) are checked the same way against
  the schemas in `backend/protocol/otlp.ts`: a wrong type, a `null` in a list
  or a list that is not one answers 400 with the field named, instead of being
  skipped. The protobuf and gRPC decoders build the same shapes, so they skip
  the check.
- The DSN path's project id is never read: Sentry SDKs require an integer
  there, and the public key alone identifies the app.
- The ingest routes (envelope, `/store/`, `/logs`, OTLP) live together in
  `backend/routes/public/events.ts`, all behind `.resolve(authorizedApp)`.
  The app it resolves carries its `logConfig`, which `/logs` reads, so one
  cached value serves every ingest route. The OFREP and flag tracking
  routes use `authorizedApp` too.
- `authorizedApp` (`backend/auth.ts`) checks the key is 32 hex characters
  before the lookup: anything else can never match, and reaching the uuid
  column with it would throw instead of answering 401.
- Redis is only a cache in front of Postgres, never the source of truth.
  Every cached tree has a root (`keys` in `backend/cache.ts`): `apps:<id>`
  (`project`), `apps:<publicKey>` (`app`, with its log setup),
  `apps:upload:<hash>` (`sdk`) and `scopes` (the permission sets). Values
  live at `<root>:<version>:<field>`; the version counter is `<root>:v`.
- `cached(root, { field: load })` reads the version, then every field in
  one `MGET`: two round trips on a hit, and Postgres is not touched. A miss
  runs `load` and stores a found value with a plain `SET … EX 300` under
  the version it read. A miss is never stored: keys come from callers, so
  storing them would let anyone fill Redis with random ones. Unknown keys
  therefore always reach Postgres, one primary-key read each; rate-limit
  them at the proxy if that ever matters.
- `forget(...roots)` bumps each root's version after the commit; values are
  never deleted. A reader that loaded the old row before the commit stores
  it under the old version, where nobody reads, so a write is never undone
  by a slow reader. The counter lives an hour, longer than any value, so a
  counter that expires and restarts finds nothing left under old versions.
- The writers know which roots they change from the write itself: rotating
  the key returns `old.public_key`, rotating the upload token returns
  `old.token_hash`, saving the log setup returns the app's public key, and
  deleting an app or project returns each app's id, public key and token
  hash (`appKeyFields`), which `forgetApps` forgets with the scopes (the
  project delete job forgets `appRoots` alone: see
  [projects.md](projects.md#implementation-notes)).
- Saving log configuration reads the app's public key in the same statement,
  without a lock. A key rotation that commits during the save can leave the
  new key's cached configuration stale for up to its 300 s TTL.
- Permissions are resolved once per request by the resolver of
  `routes/authenticated/index.ts`, through `accessFor(user)`
  (`backend/access.ts`). An app's access is its project's, cached with its
  project id in the scope cache described in
  [projects.md](projects.md#implementation-notes).
- The `/apps/:appId` and `/projects/:projectId` resolvers answer 404 for an
  id outside the caller's scope, 403 for a mutation without write access,
  and 200 with no body for a DELETE outside the scope (the delete is
  idempotent and the answer leaks nothing). Issues and metrics live under
  `/apps/:appId`, feature flags and segments under `/projects/:projectId`.
  Admin-only routes (project create, delete and duplicate, source map
  tokens, the repository, permissions, settings, notifications) live in `routes/admin`.
- A cached project id can outlive its app for a request already past the
  access check, so every write scopes itself to the app id and returns
  `undefined` for a missing row, and the routes answer 404.
- The live views read two streams of JSON lines, behind the same `/:appId`
  access check as every app route: `GET /api/apps/:appId/issues/live`, one
  line per ingest batch from the issue tracker (`receivedAt`, new issues,
  regressions, digests), and `GET /api/apps/:appId/events/live`, each
  ingested event as `/events` returns it (`id`, `receivedAt`,
  `envelopeItems`). Both are published to the `LIVE` stream (memory, 5
  minutes, 256 MB, oldest out) on `benemetrics.live.issues.<appId>` and
  `benemetrics.live.events.<appId>`; events go through the same 100 ms
  batches as the ClickHouse stream, and every row of a batch ends in a
  newline, so messages concatenate into lines.
- Both routes yield from `live` (`backend/nats.ts`): its own ordered
  consumer from `since` (or now), the stored bytes as they are. Elysia
  writes them as they are pulled, so a slow reader slows its own consumer
  only. The first line, `{ receivedAt }`, is the start time, which gives the
  browser the point to resume from even when nothing arrives. The server
  ends a stream after 5 minutes, so access is checked again on the
  reconnect; the browser reconnects with `?since=<receivedAt>` of the last
  line it read and applies a repeated line idempotently. Browsers never
  connect to NATS.
- The issue list opens sorted by most frequent, so a new issue (one event)
  joins the list by its count rather than on top. A row a live batch adds
  or changes (new, regressed, a new event) and a live event row play a
  short highlight (`live-row` in `styles.css`, off under
  `prefers-reduced-motion`); rows the server returned never do.
- Nothing filters by retention at read time. ClickHouse drops expired rows
  when it merges them away, a few hours late at most, and the daily issue
  cleanup deletes Postgres issues whose last event is older than retention.
- A retried event (same event id) is not reliably stored once: the events
  table keys on `(projectId, receivedAt, id, appId)`, every retry gets a new
  `receivedAt`, and nothing deduplicates by id. Retries are sometimes stored
  once and sometimes twice, so the test "stores a retried event id once" is a
  `todo` until ingest deduplicates.
- Event-list pagination sends both the last event's id (`cursor`) and its
  receive time (`before`), so retried IDs anchor the correct occurrence.
- `ingest` holds only what every app needs: span conversion, issue digests
  and the NATS dispatch. The SDK-only steps live in `sdkItems`, which the
  envelope and `/store/` routes run first: symbolication and replay offload
  for SDK apps. For a service app it only drops `replay_event` and
  `replay_recording` items, since a service app has no source maps and
  never shows replays; the rest of the envelope is stored. `/logs` (service
  only) and OTLP skip it. `sdkItems` writes the event id it computes into
  the envelope header, so the replay object keys and the stored event share
  one id even when the SDK sent none.
  A replay segment whose object store write fails or times out (5 s) is
  dropped, never published inline: a segment of up to 1 MiB would otherwise
  land in the `CONSUMERS` and `LIVE` streams, and replays are best effort.
  The rest of the envelope is stored and the response is still 200.
  Segments are written gzipped with `Content-Encoding: gzip`, so the browser's
  `fetch` of the presigned URL decodes them and the frontend reads plain
  JSON; the segment list's `bytes` is the stored (compressed) size. Objects
  written before this stay uncompressed and read the same way.
- Sentry span-v2 items and OTLP spans become transactions through one
  builder (`domain/span-transaction.ts`); OTLP spans are first shaped like
  span-v2 items, so an OTLP span's `sentry.op` attribute now sets its op.
- Event ids are checked once at the entrance, by the schemas in
  `protocol/sentry.ts` and `protocol/otlp.ts` (a string of 1 to 64
  characters, else 400); past that, an id is either there or missing and
  gets a random one. The id keys the stored event and names its replay
  objects. SDK ids are 32 hex characters, 36 with dashes.
- Releases are bounded and stripped of characters that would break the
  issue query language (`release:"…"`).
- Source maps are applied before issues are grouped, and grouping uses the
  original frame positions.
- Some SDKs send an item with `length: 0` and put its payload on the next
  line. The parser looks ahead: another item header there means the item was
  an empty placeholder.
- Replay segments go to S3 through a client created per call: Bun's global
  `s3` client stops working once a server listens in the same process, as
  the test suite does for every file. Purging an app's replays deletes page
  after page until a listing comes back empty.

### Log pipeline

- A pipeline is the saved log setup itself; the target fields are one fixed
  list (`targets`). The browser preview adds its example lines (`samples`).
  An empty regex means the default pattern, resolved when the line is parsed.
- Log regexes never reach JS `RegExp`, which backtracks: a pattern like
  `(b+)+$` takes exponential time, and these run on every line of every
  tenant. `shared/regex.ts` loads Rust's `regex` compiled to WASM (from the
  file in Bun, by URL in the browser), so preview and ingest accept exactly
  the same patterns.
- Compiled patterns are cached, at most 256, oldest out; a dropped pattern's
  WASM memory is freed by its finalizer. A pattern that fails to compile is
  cached as its error, the last line of the engine's diagram.

### Releases

A release's issues are the ones it touched; it introduced those whose
earliest retained event is in it, and regressed those an event of it reopened
after they were resolved. See [releases](releases.md).

### Rules and replays

- An alert rule PATCH merges inside `updateMerged`: it reads the row with its `xmin`
  and writes only if `xmin` is unchanged, else rereads and merges again, so
  concurrent PATCHes merge onto the latest state instead of overwriting it.
- A rule carries its target channels twice: `channelIds` for the
  evaluator and `channels` (named) for the alerts page, which pages its
  rules and never loads every project channel to name them. A rule targets
  at most 100 channels. The page's delivery picker, and the project page's
  channel list, read the channels a page at a time. A save puts the
  answered row in place instead of reloading the list.
- A replay's object prefix is built from the scope-checked app row, never
  from the request, so a replay id can only address that app's segments.

### UI

- The platform list lives once, in `shared/apps.ts`: the server's schema and
  the UI's platform picker and types all read it.
- DSNs are composed in the browser, never stored, from the origin the UI was
  reached on, so an https deployment never hands out http DSNs.
- The app layout stays mounted when switching apps: a reload keeps the
  current app on screen, and only a first load or a switch to another app
  shows the placeholder.
- The Events tab takes a preset's start time when the preset is picked: a
  fresh `Date.now()` on every render would change the query and refetch in a
  loop. A live event is newer than any closed range, so it is added only when
  the range is open-ended, and once (by id).
- The Events, Issues and Performance tabs show no live indicator: new events and
  issues join the top of the list, and the performance page reads again, as they
  arrive. Each Events row links to the
  event's page, apart from its replay badge.
- The Events tab filters by level with the same segmented tabs as the Issues
  tab's statuses.
- A replay segment (an envelope with a `replay_event` item) is not an event of
  its own: it belongs to the event whose `contexts.replay` names the replay.
  The events list leaves such envelopes out (the live stream too), and the
  replay is watched from the event's replay badge or page. A session update is
  listed as "Session <status>" and reads as `info`, while the server stores it
  with the level `error`.
- An event that belongs to an issue opens the issue page with that event
  selected (`GET /api/apps/:appId/events/:eventId/issue` names the issue, 404
  when there is none; the issue page reads `?event=`). Its stack trace, tags
  and replay card are the selected event's, and the event is listed first in
  "Recent events" when it is not among the latest 20. An event with no issue
  (transaction, session, feedback) keeps its own page: type, stack trace, tags,
  a replay card with "Watch replay" when it carries a replay id, and the stored
  event as JSON under "Raw event".
- An issue's details show a histogram of its events by hour over the last 24
  hours (`GET /api/apps/:appId/issues/:id/histogram`, always 24 rows, empty
  hours counted as 0). It loads on its own, with a skeleton. An occurrence
  that carries a replay (the issue index keeps each event's `replayId`) has its
  replay badge and "Watch replay" in the details.
- A replay loads segment by segment, in order, and plays from the first one:
  the player starts once it holds two events and each later segment is added
  to the running player (`addEvent`), which also lengthens its timeline. A
  segment that fails after the first ends the load and keeps what has arrived;
  one that fails before any event shows "Replay unavailable". The replays
  route answers 503 when the object store is down, which is the same failure.
- The replay player takes the width of the replay panel and a height that keeps
  it inside the window; it never overflows the screen.
- The issue search offers no `is:` or `environment:` keys; a typed `is:` still
  filters, and the status tabs write it.
- The Issues tab adds a live batch's new issues only while the filter is a
  status alone (another filter could exclude them).
- The Issues tab always shows its status tabs: unresolved, resolved, ignored
  and all (the release pages link to it with `status=all`). Its filter
  suggestions come from the list on screen. An unfinished term such as
  `release:` is no valid query: the list stays as it was (with the error) so
  that the values can still be offered.
- The Performance tab reloads on live events, throttled to one reload in 2
  seconds: under steady traffic a debounce would never fire. Each vital
  (LCP, INP, CLS), the transactions table and the chart load from their own
  request and show their own skeleton, with a retry on failure; a reload keeps
  what is on screen.
- `useLive` reads a live stream with a reader loop: Safari does not iterate a
  `ReadableStream`.
- The event routes return stored rows as they are (`id`, `receivedAt`,
  `envelopeItems`). The browser parses
  them with `lib/event-view.ts` for the list, the event page and an issue's
  latest event; the server never parses a stored event to read it.
- The Events level filter mirrors the ClickHouse `level` column: `debug`
  reads as `info`, and a missing or unknown level is `info` for a
  transaction and `error` for anything else.
- Performance charts bridge an hour without samples (a null point), and rows
  are selected by name, since a live reload re-sorts them.
