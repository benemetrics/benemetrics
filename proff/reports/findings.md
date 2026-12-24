# Findings

Run: `proff-a653580c` (master at #49) on one machine (12 cores, 15 GB, one busy disk) that also
runs the load generator and Chrome. Tables are in [latest.md](latest.md). Ramp 20 → 200 → 1,000 → 2,500
→ 5,000 → 10,000 → 20,000 rps, six API replicas, no CPU limits.

## Ingest ceiling

- Clean up to **2,500 rps** (p99 510 ms, no failures).
- From 5,000 rps up it accepts a flat **3.4 to 4.1 k rps** whatever is offered; at the 20 k target p50 is
  0.6 s, p99 8.8 s, with 269 `503` and 288 timeouts out of 373 k accepted (the generator then holds
  back 1.77 M requests because its connections are all busy).
- The `503`s are `NatsPublishError`: ingest awaits the JetStream ack, and the ack is slow. Replays fail
  most (288 of 11 k, p50 5.5 s): their segment is written to RustFS first, which logs
  "The service is unavailable" and keeps the segment inline.
- It is not CPU in the API: the six replicas used 260 to 340 % of 1,200 % available. ClickHouse sits at
  about 1.4 to 1.5 cores from 2,500 rps up (flat, so it looks like a ceiling, not proven to be one). The host
  disk reported a full I/O stall above 0.5 s in 28 of 59 sample windows (worst 11.6 s), which is where
  JetStream acks, ClickHouse inserts and Postgres commits all wait.
- NATS backlog peaks: the API's own `benemetrics-backend-consumer-events` 19.9 k messages,
  `clickhouse-events` 3.0 k, `clickhouse-metrics` 0.4 k; NATS memory reached 1.9 GiB of its 2 GiB cap.
  Not proven which component is the limit; the next step is to repeat on a machine with NVMe or the
  data directories on tmpfs, and to give the load generator its own host.

## One API replica, and an experiment that did not work

With `REPLICAS=1` ([baseline-1-replica.md](baseline-1-replica.md)) the stack is clean up to 1,000 rps and then
accepts a flat 2.0 to 2.3 k rps. The API process sits at about 100 % CPU, one saturated core, while ClickHouse
averages 58 to 119 %: **with one replica the limit is the API's ingest path** (about 430 µs of CPU per request),
not ClickHouse. Reaching 20 k rps in one API means cutting that cost about ten times or running the ingest on
more than one thread.

Tried: `nats_max_block_size = 65536` and `nats_flush_interval_ms = 5000` on the NATS engine tables (and, on the live
server, `stream_poll_timeout_ms` / `stream_flush_interval_ms` = 5000), to get fewer and larger parts
([nats-batching-1-replica.md](nats-batching-1-replica.md)). **No effect**: 492 new parts of 2,377 rows on
`benemetrics_metrics` against 500 of 2,647, merge time 21 s against 25 s, accepted rps within noise (1.8 to 1.95 k
against 2.0 to 2.3 k). The settings were applied (checked in `SHOW CREATE TABLE`), so the flush is not driven by
them. The likely driver is that the consumers are caught up: the API publishes one message per 100 ms window
(`backend/nats-bucket.ts`) and ClickHouse flushes a block whenever it has drained what is pending, which at
1 to 2 k rps is about one part per table per second. The change was reverted. At that rate parts are not the
problem; the merge rewrite of `benemetrics_metrics` and `benemetrics_events` is.

## Where one API's CPU goes (CPU profile, 1 replica, ~1,200 rps)

`PROFILE=1`, 70 k requests, 73 s of CPU (the process is saturated). Shares, with the profiler's overhead
inflating the absolute numbers (a warm in-process benchmark parses an envelope in 5 to 43 µs, far below what
the shares imply), so read this as a ranking:

| area | share | what it is |
|---|---|---|
| arktype validation | 21 to 27 % | `backend/arktype-config.ts` sets `onUndeclaredKey: "delete"` globally, which turns every schema into a morph, so each `valid()` deep-clones the payload and `valid` then returns the original and drops the clone. Warm microbenchmark: `parseEnvelope` 17 µs with `"ignore"`, 76 µs with the real config; `"ignore"` globally gives 0 clones and still rejects arrays. The per-type `.onUndeclaredKey("ignore")` in `sentry.ts` has no effect while the global is `"delete"`, and `Type.allows` skips the `.narrow()` (an array passes) so it cannot replace the call |
| Postgres through drizzle | 17 % | one `select ... from source_maps` per error event (1,504 queries for 1,500 error events in a 5,000-request run), plus drizzle's query building |
| NATS bucket and client | 15 % | per-row `JSON.stringify`, string concatenation, `Buffer.byteLength` twice per line, the publish |
| request body read | 7.5 % | `readBytesCapped` |
| envelope parse | 7.5 % | `parseEnvelope` takes a string, so the bytes are decoded by the body reader and encoded again |
| source-map symbolication | 7 % | `trace-mapping` and the frame matching, on top of its query |
| Elysia / HTTP | 7 % | |
| `domain/ingest` | 5 % | |
| Valkey (`cached()`) | 1 % | two round trips per request |

Ordered by cost over effort: stop the clone (needs the global `onUndeclaredKey` decision above: every route body that
relies on stripping unknown keys would need `"delete"` set on it), cache the source-map lookup (one Postgres query per
error event today; the cache design rule makes a key from client-sent filenames unsafe, so it needs a bounded key).
Handing the body bytes to `parseEnvelope` is worth only a few µs. None of them alone moves a single API near 20 k rps: the
profile has no dominant item, so 20 k per process needs the ingest path to do far less per request (publish the
raw body and validate, symbolicate and extract digests in the consumer) and more than one thread per API.

## Fixes applied and measured (1 replica, compiled build, `bun proff/bench.ts`)

| change | accepted at a 4,000 rps target | API CPU per request at saturation |
|---|---|---|
| baseline | 2,249 to 2,364 rps | 424 to 444 µs |
| arktype 2.2.8 to 3.0.11 and precompiled validators | 3,323 to 3,725 rps | 252 to 253 µs |
| source-map rows cached per app in Valkey | 2,700 to 3,666 rps (noisy) | 251 to 259 µs |

The cache removes the Postgres query from the ingest path (1,504 statements for 1,500 error events in a
5,000-request run before, none after) but did not lower the API's CPU per request: `cached()` costs two Valkey
round trips and a JSON parse per error event, about what the query cost. What it buys is no Postgres dependency
or load on that path, and the lookup the symbolicating consumer will reuse.

Precompile needs the config module imported first by every bundled entrypoint. `backend/consumer-entry.ts` did not,
so the consumer exited at boot in the previous build (found when its NATS backlog grew to 7,216); it now imports it
first, and `backend/unit/entrypoints.test.ts` checks every entrypoint in `scripts/build.ts`.

## ClickHouse

1. **Merge write amplification.** At the peak the NATS tables flush parts of 67 to 3.9 k rows
   (`benemetrics_metrics` 549 parts, 105 merges, 61 s; `benemetrics_events` 59 s of merging for 958 k rows).
   `benemetrics_issue_stats` merges look like 40× only because the aggregating engine collapses its rows.
   The NATS engine settings do not change the part size (see above); partitioning, codecs and insert-side
   batching are what is left to try.
2. **Dashboard queries are slow on a loaded ClickHouse**: `metrics/breakdown` p95 1.0 s, `metrics/series`
   1.0 s, `metrics/stats` 450 ms, the release list with crash-free 870 ms (1.6 M rows read), session
   counts 985 ms (0.9 M rows). The Performance tab fires one of each per card.
3. **`INSERT INTO benemetrics_llm_hourly` runs every cycle with no rows to insert** on apps with no LLM
   data: 21 inserts, 6.3 s total, p95 1.7 s. Skip the insert when the rollup is empty.
4. The events list reads whole `envelopeItems` blobs with `FINAL` and a `position()` scan (134 MiB peak).

## UI while ingest is at its limit

19 page loads: 0.2 to 1.7 s, except "flags" 9.4 s (first paint 9.3 s). API calls from the browser are
several times slower than the server's own spans (`metrics/stats` p50 1.4 s against 440 ms), so
most of the wait is queueing in front of the server, not in the route.

## Bugs found in the repo (not fixed here)

- `docker-compose.yml` starts the consumer with `bun consumer-entry.js` → `Module not found`: the image
  exposes it as an executable on PATH (as Helm does). With plain Compose no jobs, alerts or issues are
  produced. `proff/compose.yml` overrides the command.
- The stock Keycloak realm allows redirect URIs `http://localhost:*/*`, which Keycloak does not accept for
  a specific port, so login fails with "Invalid parameter: redirect_uri" on any non-default port.

## Corrections to earlier conclusions

An earlier two-stack 20 rps run blamed "1 CPU collapses at ~2.5 k rps" and multi-second ingest freezes
on the app. Most of that was the harness: Docker's published-port proxy burned ~300 % CPU and Bun's
`fetch` opens a connection per request. Sending to the load balancer directly over keep-alive sockets
removed it. The 1 to 8 s freezes seen then while browsing were attributed to host I/O; that is
consistent with the I/O pressure above but was not isolated.

## Caveats

One run, one machine shared with the load generator and Chrome. Route tables hold only the 100
server requests the UI made. Read p95 of rare routes as "at least this slow once".

## Function-level CPU profile of the API (1 replica, 4,000 rps target)

Workflow: `bun proff/api-bundle.ts` (production bundle, readable names), start the stack with `PROFILE=1`, load, `docker stop -t 30 proff-backend-1`, then `bun proff/rollup-fn.ts <profile.cpuprofile> fn1 fn2 ...`.

Share of API CPU: `bestFor` 19.2 % (after caching the whole per-app source-map set, it re-derived file and basename per row, tier and frame), NATS `flush` 11.1 %, `ingest` 10.4 %, `parseEnvelope` 9.0 %, `Bucket.push` 7.6 %, `symbolicateFrames` 4.4 %. `JSON.stringify` 11 % (`ingest` builds the message strings, `Bucket.push` escapes them again) and `JSON.parse` 10.5 % (`parseEnvelope` parsed every payload twice; `cached()` parses the app's source-map rows per error event).

Fixes: names derived once per event in `bestFor`; each payload parsed once in `parseEnvelope`. Measured effect is small: 246-248 µs per request (was 251-259), 2.9k rps accepted. The profiler inflates `bestFor`; the real ceiling is spread across JSON work and the HTTP server.

## Remote SUT: batching, replay uploads and the 5 s tail

- 20 ms bucket flush plus one multi-row issue upsert and one transaction per NATS message (`0267c7e8`): the backend consumer's pending count stayed at 0 from 3k to 12k rps. Before, it reached 8–11k at 9k rps.
- Every replay upload timed out at 5000 ms and fell back inline. Cause: the object store is fsync-bound on this host. `dd oflag=dsync` of 4 KiB writes takes about 3.9 ms bare on the host NVMe (consumer drive, no power-loss protection), about 9 ms inside the container. rustfs tops out at about 330 PUT/s here, however many are in flight.
- The same rustfs with `/data` on tmpfs does about 7,000 PUT/s, p50 2 ms. At the 6k rps stage the upload timeouts dropped from 1,491 to 10, but accepted rps did not improve and p99 stayed at 4–5 s.
- The API pod used 0.4–0.5 of its 1-core limit during those stalls, so it is not CPU-bound.
- Run-to-run variance at the same target and image is large (6k target: 1.8k, 2.2k, 4.2k, 5.3k accepted). The Incus host has 15.7 GB RAM, 4,064 of 4,096 MB swap in use and about 20 other containers, so remote numbers above about 3k rps are not reliable. At 3k rps all runs were clean (p50 17 ms).
