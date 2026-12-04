# Apps

An app is one thing that sends telemetry: a web frontend, a backend service,
a mobile app, or a log/metrics source. It belongs to exactly one project, and
everything it sends (events, issues, metrics, replays, alert rules) is scoped
to it.

## What an app is

| Field       | Notes                                                                                  |
| ----------- | -------------------------------------------------------------------------------------- |
| `name`      | Free text, trimmed, 1–200 characters. The only field `PATCH /api/apps/:id` changes.    |
| `platform`  | `frontend`, `backend`, `mobile` or `service`. Fixed at creation; a change is rejected. |
| `publicKey` | The DSN key: a uuid, shown as 32 hex characters without dashes. Rotatable.             |
| `service`   | A service app's own state (below); `null` for the other platforms.                     |

The platform decides what the UI shows: `service` apps get **Log setup** and
**Metrics setup** tabs and a "Log ingest URL"; the others get **Releases**, a
"DSN" and, for admins only, a source map token (non-admins never request it).
A tab the platform lacks, opened by URL (say
`/log-setup` on a frontend app), redirects to the app's issues.

### Platform state

`apps` holds only what every platform shares. Each platform's own state lives
in its own table, so platforms grow independently. Service apps have
`app_services`:

| Field          | Notes                                                                                          |
| -------------- | ---------------------------------------------------------------------------------------------- |
| `logConfig`    | How log lines are parsed and mapped (log setup). `null`: logs are rejected until one is saved. |
| `scrapeConfig` | A Prometheus endpoint to pull metrics from (metrics setup). `null` means no scraping.          |

The row is created by the first save. Its foreign key carries the platform,
and a check pins it to `service`, so the database itself refuses log or scrape
setup for any other app. The API answers such a save with a 400, and
`POST /api/:id/logs` rejects the keys of non-service apps with a 400: only
a service app can have a log setup, so the missing setup is the one check.

SDK apps (`frontend`, `backend`, `mobile`) have `app_sdks`, which holds the
source map upload token:

| Field         | Notes                                                                    |
| ------------- | ------------------------------------------------------------------------ |
| `tokenHash`   | SHA-256 of the token; the raw token is shown once, when it is rotated.   |
| `tokenPrefix` | The first 8 characters, shown in the UI to tell tokens apart.            |
| `lastUsedAt`  | The last upload that used it, at minute resolution. Reset by a rotation. |

The row is created by the first rotation, and the app's uploaded source maps
hang off it. A check pins its platform to the SDK platforms, so the database
itself refuses source maps for a service app; rotating a service app's token
is a 400.

## Access

There are no per-app grants. A user can read an app when they can read its
project, and write to it when they can write to the project. Creating an app
is a project write. Without write access the app's write actions (edit, delete, key rotation,
issue status, alert rules, log and metrics setup) are hidden; an alert rule's
switch stays visible, disabled, since it shows whether the rule is on. The
backend enforces the same rule.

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

| Endpoint                       | What it takes                                                                  |
| ------------------------------ | ------------------------------------------------------------------------------ |
| `POST /api/:id/envelope/`      | Sentry SDK envelopes: events, transactions, spans, sessions, replays, feedback |
| `POST /api/:id/store/`         | A single legacy Sentry event (must be a JSON object)                           |
| `POST /api/:id/otlp/v1/traces` | OTLP/JSON traces, stored as transactions                                       |
| `POST /api/:id/logs`           | Newline-separated log lines, run through the app's log setup                   |

Defaults for the size limits are listed below. Each can be overridden with an
`INGEST_MAX_*` environment variable:

- Envelope body: 1 MiB; 4 MiB decompressed; 20 MiB for replay envelopes.
- Items per envelope or log batch: 100, or 500 with replays.
  The Vector config the Log setup page generates batches within these
  (100 lines, 1,000,000 bytes): a rejected batch is dropped, not retried.
- OTLP body: 4 MiB, 1000 spans.

Every SDK `event` item becomes an issue occurrence whatever its level, as in
Sentry, grouped by fingerprint into an issue. Fingerprints are capped at 500
characters. Log lines differ, see below. An event id that is not a string
of 1 to 64 characters is replaced with a random one, in envelopes and OTLP
span ids alike.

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
  mapping to fall back on. Saving takes effect on the next push.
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

The app and its log setup are cached for up to an hour; saving the log setup,
rotating the key or deleting the app takes effect at once.

### Metrics setup (Prometheus scraping)

The app's `url` is fetched every `frequency` seconds (60 to 3600). The text
exposition format is parsed into metric samples tagged with their labels.

The scraper does **not**:

- **Run more often than once a minute:** it ticks once a minute, so a 90s
  frequency means every 2 minutes.
- **Keep large or slow responses:** it stops at 1000 samples, times out
  after 5 s, and refuses lines over 64 KiB.
- **Keep histogram `_bucket` series.**
- **Keep series named like a derived metric:** `event_count`,
  `error_count`, `fatal_count`, `session_total`, `session_crashed`,
  `duration` and `failure_rate`. SDK measurements named like the first five
  are dropped too.
- **Reach blocked addresses:** IP literals are rejected when saving, and
  every fetch and redirect is egress-checked. Loopback is allowed.
- **Report failures:** a failed scrape is silently retried at the next
  interval.

Set `prefixes` (at most 100) to keep only series whose names start with one
of them.

## Lifecycle

- **Rotate key:** the old key stops working immediately; SDKs must be
  updated.
- **Delete:** removes the app with its issues, alert rules, source maps and
  source map upload token, and stops ingest at once. Stored events, metrics and replays are
  kept (unreachable) until retention expires them, unless:
- **Delete with `purge=true`:** a background job deletes the app's events,
  metrics, issue events and replays after `APP_PURGE_DELAY_MS`
  (default 1 hour). The delay lets events already in flight land first.
  The job is published inside the delete's transaction, before the commit
  (`beforeCommit` of `appDAO.delete` and `projectDAO.delete`): a publish
  that fails rolls the delete back, and a commit that fails after the
  publish leaves a job that purges nothing, since it skips an app that
  still exists. The delay must therefore outlast the commit. Deleting a
  project with `purge=true` queues this for each of its apps.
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
  `(id, platform)`, the target of each platform table's foreign key. `app_services` carries the platform in its key, pinned to
  `service` by a check, so the database itself refuses setup for other apps.
  The setup routes have no platform check of their own: the foreign key
  violation is their 400.
- `app_sdks` does the same for the SDK platforms. Its row has no single
  platform to default to, so the rotation copies it from `apps` in one
  `insert … select` that skips service apps; an empty result is the
  rotation's 400. `source_maps` and `source_map_chunks` reference
  `app_sdks`, so source maps cannot exist without an SDK row and are deleted
  with it.
- Upload requests resolve their token through the cache under
  `keys.apps.byToken(tokenHash)`, and a rotation forgets the old hash's node.
  `lastUsedAt` is
  written in the background, at most once a minute, so no upload request
  waits on it.
- Event-store reads pass the app's `projectId`: it is the prefix of the
  ClickHouse sort key.
- A purge job's NATS message id is `app-purge:<appId>`, so repeated deletes
  queue one purge.

### Ingest

- The DSN path's project id is never read: Sentry SDKs require an integer
  there, and the public key alone identifies the app.
- The ingest routes (envelope, `/store/`, `/logs`, OTLP) live together in
  `backend/routes/events.ts`. Envelope, `/store/` and OTLP sit behind
  `.resolve(authorizedApp)`; `/logs` sits behind `authorizedLogApp`, which
  also returns the log setup. Each handler receives the app the way
  `/api/apps/:appId` routes do. The OFREP and flag tracking routes use
  `authorizedApp`.
- `authorizedApp` (`backend/auth.ts`) checks the key is 32 hex characters
  before the lookup: anything else can never match, and reaching the uuid
  column with it would throw instead of answering 401.
- Every Redis key lives in one tree, `keys` in `backend/cache.ts`. A node
  groups the keys of one credential under one prefix: `byPublicKey(pk)` is
  `row` (`apps:<pk>`) and `logConfig` (`apps:<pk>:log-config`), `byToken`
  is `row` (`apps:upload:<hash>`). `forget(node)` deletes every leaf of the
  node and stores the `null` tombstone on its `row`, in one round trip, with
  no `SCAN`. A new cached value under a credential is a new leaf, and every
  delete of that node picks it up.
- Every ingest path and OFREP flag evaluation resolve a key through the
  read-through cache on `byPublicKey(pk).row`: the key's app (`id`,
  `projectId`, `platform`, `publicKey`), so a hit is one Redis `GET` and
  never touches Postgres. `/logs` reads `row` and `logConfig` in one `MGET`
  (`cachedMany`), so it is one round trip as well. Unknown keys and apps
  without a log setup are not cached, so they always reach Postgres.
- `backend/cache.ts` has these calls. `cached(key, load)` is for readers: it
  returns the cached value, or runs `load` and stores a non-empty result with
  `SET NX`, so it only fills an empty slot. `store(key, value)` is for
  writers, after their database write: a plain `SET` of the new truth, the
  fresh row or `null` for a key that is gone. A reader that loaded the old
  row either lands before the writer and is overwritten, or after it and is
  refused by `NX`. A stored `null` answers the dead key from Redis for an
  hour. Entries live an hour. Concurrent calls for one key share one lookup,
  so a request arriving during a write can get the value read just before
  it. A Redis failure falls back to `load`.
- `cachedMany(entries)` reads several keys in one `MGET` and runs `cached`
  for each miss, so a full hit is one round trip.
- The writers know which keys they change from the write itself: rotating
  the key returns `old.public_key`, rotating the upload token returns
  `old.token_hash`, and deleting an app or project returns each app's public
  key and token hash (`appKeyFields`), which `forgetApps` forgets.
  Saving the log setup gets the app's public key from the upsert's
  `RETURNING` and stores only the `logConfig` leaf, inside the transaction
  while the `app_services` row is still locked. Two concurrent saves
  therefore reach Redis in the same order as Postgres, and a failed store
  rolls the save back. It never writes the app's `row`. A save that
  returned the key just before a rotation writes the old key's leaf, which
  nothing reads again, since the old key's `row` is a tombstone.
- Admins (the `OIDC_ADMIN_GROUP` claim) skip every access check:
  `permissions` returns `perms: null` for them without touching Redis.
- For everyone else, access lives in Redis keys that only writers and the
  rebuild set: `keys.access.user(identityId)` (`access:user:<id>`) from the identity's enabled
  grant and `keys.access.group(group)` from the group's enabled rules, each
  `{ [projectId]: writable }`. `permissions` reads the user's key and one per
  token group in one `MGET` and merges them. No key at all is a 401; a write
  by someone with no writable project is a 403.
- The grant and rule DAOs refresh the keys of the identities and groups a
  write touches, the old and the new one when an update renames them
  (`RETURNING old.*`). Deleting a project refreshes the identities and groups
  linked to it. Creating projects or apps changes nobody's access.
- `keys.apps.projects` (`apps:projects`) is a Redis hash from app id to project id, kept by the
  apps code in `routes/apps.ts`, not by the access data. Apps never move, so
  `appProject` fills it on a miss: it reads the app's project from Postgres,
  stores it with `HSET` and answers 404 for an unknown app, for admins too.
  No create route writes it, and an app created a moment before a rebuild
  swaps the hash is found again on its next miss. The app and project
  delete routes remove their apps (`removeApps`).
- `assertAccess({ request, perms, projectId })` passes for admins and
  otherwise answers 404 when the project is not in the caller's access or is
  read-only for a mutation: never 403, so nothing reveals that a project or
  app exists. Every route under `/apps/:appId`, issues included, lives in
  the one `/:appId` group of `routes/apps.ts`, which runs
  `.resolve(appProject)` then `.onBeforeHandle(assertAccess)` once for all of
  them; the issue list and detail logic lives in `domain/issues.ts`. Project
  routes pass the path id; flag and
  segment routes pass the loaded row's project id. Admin requests on an
  unknown project id reach the handlers, which answer with their own 404 or
  an empty list.
- `keys.access.ready` (`access:ready`) marks a complete rebuild of the access keys, and the
  `ready` field of `apps:projects` one of the hash. Both expire after 5
  minutes, and the next read after that (or after Redis lost its data)
  rebuilds the set from Postgres, once per process, then answers. So
  anything a write could not reach is corrected within 5 minutes: a Redis
  write that failed after the database commit, a rebuild that read the rows
  just before a write and stored them just after it, or two concurrent edits
  of one grant or rule.
- The rebuild overwrites every access key and gives each a 10 minute TTL,
  longer than the marker's, so a key never lapses while its marker stands;
  writers set the same TTL. A key no rebuild rewrites (a grant or rule that
  is gone) expires on its own. `apps:projects` is rebuilt into a fresh key
  and swapped in with `RENAME`, which drops the fields of deleted apps; the
  hash carries the marker's 5 minute TTL, and a miss written to a missing
  hash only leaves a partial one without `ready`, which the next read
  replaces.
- An app id in `apps:projects` can outlive its app for a moment: a delete
  that lands between the access check and the handler, or up to 5 minutes
  after a rebuild that raced the delete. So `update`, `rotatePublicKey` and
  `findIngestById` return `undefined` for a missing row and the routes
  answer 404. Saving the log setup of a missing app fails earlier, on the
  `app_services` foreign key, with the same 400 an SDK app gets.
- Routes resolve the caller with `.resolve(permissions)` in each route file,
  so it runs once per request.
- Metrics without an app or project read the caller's projects
  (`projectId IN …`), or everything for admins. The NATS live feed allows an
  admin every project's subjects.
- Nothing filters by retention at read time. ClickHouse drops expired rows
  when it merges them away, a few hours late at most, and the daily issue
  cleanup deletes Postgres issues whose last event is older than retention.
- A retried event (same event id) is not reliably stored once: the events
  table keys on `(projectId, receivedAt, id)`, every retry gets a new
  `receivedAt`, and nothing deduplicates by id. Retries are sometimes stored
  once and sometimes twice, so the test "stores a retried event id once" is a
  `todo` until ingest deduplicates.
- `ingest` holds only what every app needs: span conversion, issue digests
  and the NATS dispatch. The SDK-only steps live in `sdkItems`, which the
  envelope and `/store/` routes run first: symbolication and replay offload
  for SDK apps. For a service app it only drops `replay_event` and
  `replay_recording` items, since a service app has no source maps and
  never shows replays; the rest of the envelope is stored. `/logs` (service
  only) and OTLP skip it. `sdkItems` writes the event id it computes into
  the envelope header, so the replay object keys and the stored event share
  one id even when the SDK sent none.
- Every ingest path keeps an event id only if it is a string of 1 to 64
  characters (`usableEventId`): the id keys the stored event and names its
  replay objects. SDK ids are 32 hex characters, 36 with dashes.
- Releases are bounded and stripped of characters that would break the
  issue query language (`release:"…"`).
- Source maps are applied before issues are grouped, and grouping uses the
  original frame positions.
- Each ingested event pings the browser live feed on the app's own subject.
  The ping is empty: the page refetches, and sample tag values never reach
  browsers. Session counts alone do not ping, since no live view shows them.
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

A release's issues are the ones it touched; it introduced those first seen
in it, and regressed those whose first occurrence in it came after they were
resolved.

### Scraping

- The schedule is the `scraped_at` column of `app_services`. Each sweep runs
  one `UPDATE … RETURNING` that claims the due targets and stamps them, so
  replicas share one schedule without a lock: Postgres row locks hand each
  target to exactly one sweeper. Saving a scrape setup clears `scraped_at`,
  so a changed URL is scraped on the next sweep.
- The sweep runs once a minute, a few milliseconds either side; due checks
  allow 5 s of slack, or a 60 s target would be scraped every two minutes.
- Ten targets are scraped at a time, so one slow target (up to its 5 s
  timeout) cannot push the rest past their interval.
- The body is streamed line by line and parsing stops at 1000 samples, which
  cancels the rest of the download. A line over 64 KiB ends the read.
- Every fetch and redirect is egress-checked, since the URL is writer
  controlled; saving only checks IP literals (no DNS lookup).

### Rules and replays

- An alert rule PATCH merges inside `updateMerged`, against the locked row:
  concurrent PATCHes merge onto the latest state instead of overwriting it.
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
  the range is open-ended.
- The event routes return stored rows as they are (`id`, `receivedAt`,
  `envelopeItems`), the same shape the live feed carries. The browser parses
  them with `lib/event-view.ts` for the list, the event page and an issue's
  latest event; the server never parses a stored event to read it.
- The Events level filter mirrors the ClickHouse `level` column: `debug`
  reads as `info`, and a missing or unknown level is `info` for a
  transaction and `error` for anything else.
- Performance charts bridge an hour without samples (a null point), and rows
  are selected by name, since a live reload re-sorts them.
- The metrics setup form checks the server's rules (`scrapeConfigSchema`)
  before saving, so the user sees the reason, not a bare "Invalid request".
