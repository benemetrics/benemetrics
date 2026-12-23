# Findings of the first run

Run: `proff-5141a411` (master at #49), 20 rps for 7 minutes, 8,399 requests, no failures,
plus 6 minutes of browsing (80 page loads). Tables are in [latest.md](latest.md).
The stack under test had the limits of `docker-compose.stress.yml` (1 CPU for
the API, ClickHouse, Postgres, NATS and RustFS).

What held up: the API used 2% CPU and 128 MiB at peak, the NATS backlog never passed 73
messages, nothing failed, source maps symbolicated every error (`frontend/src/...`),
and no route repeats a statement more than twice per request (no N+1).

## Ranked

1. **The API freezes for 1 to 8 seconds while the UI is browsed during ingest.**
   Ingest alone: p99 150 ms. With browsing: p99 1.4 to 6 s, max 5 to 8 s. Trivial
   routes show it too (`GET /api/apps/:appId/`: p50 1.8 ms, max 4.4 s; `/api/notifications/dlq`
   max 0.9 s with no database call). In the first full run the delays counted down by one
   second per second and ended together (8.4 s, 7.5 s, 6.6 s ... 2.6 s), which is one
   freeze, not many slow requests. Host disk I/O is the best explanation: `/proc/pressure/io`
   "full" stalls exceeded 0.5 s in 93% of sample windows (worst 4.2 s) while the same host is
   near 0 when idle, and in the last run the load generator's own loop stalled for 2.3 s. Each route
   alone does not reproduce it (`stall.ts`, `live.ts`). Not proven to be the app: the next
   check is the same run on a machine with a fast disk, or with Postgres, NATS and ClickHouse on tmpfs.

2. **ClickHouse is the first thing to saturate, because of the parts it writes.**
   At 20 rps it used 49% of its CPU limit on average (peak 103%) and was throttled in 28 to 37% of
   periods. Almost none of it is queries (331 SELECTs cost 2.7 CPU-s). The NATS tables flush tiny
   parts: `benemetrics_metrics` 1,961 parts of 15 rows, `benemetrics_events` 1,401 parts of 7 rows, the two issue
   tables 1,126 parts of 2 rows. 703 merges then rewrote 10.3 M rows to keep 29 k (354×) on
   `benemetrics_metrics`, 56 s of merge time. Part counts stayed under 10, so nothing fails, but the CPU and
   the fsyncs scale with the flush rate and not with the data. Larger NATS engine blocks or a longer flush
   interval is the thing to try; it would also lighten finding 1.

3. **Dashboard queries get slow once ClickHouse is throttled.**
   `metrics/stats` p95 418 ms (51 calls, p50 14 ms), release list 600 to 760 ms for 8.8 k rows read, the
   session/crash-free query p95 590 ms, issue list up to 1.3 s in the first run. The Performance tab of
   any app takes 2.2 to 2.7 s to have its data (it issues one stats, series and breakdown call per card),
   and the project page up to 2 s. The browser sees 2.3 s on `metrics/series` where the server saw 85 ms at p95: the
   freezes of finding 1.

4. **Replay ingest is the slowest kind**: p95 2.3 s against 200 to 550 ms for the others (its segments are written to
   object storage inline).

5. **Small things**: the LLM rollup inserts zero rows into `benemetrics_llm_hourly` every cycle on an app with no
   LLM data (9 inserts, 120 ms at worst); the events list reads whole `envelopeItems` blobs with `FINAL`
   and a `position()` scan (27 MiB peak per query, 6 k rows).

## A bug the run found

`docker-compose.yml` starts the consumer with `bun consumer-entry.js`, which fails with `Module not found`:
the image exposes `consumer-entry.js` as an executable on PATH (as Helm uses it), not as a file in the
working directory. With plain Compose no issues, jobs or alerts are produced. `proff/compose.yml`
overrides the command; `docker-compose.yml` is untouched.

## Caveats

One run, one machine (12 cores, a busy SATA disk, 15 GB), two stacks and a Chrome on it. The route tables hold
50 to 80 requests per route, so read p95 of the rare routes as "at least this slow once".
