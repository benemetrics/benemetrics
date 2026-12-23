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

## ClickHouse

1. **Tiny parts and merge write amplification.** At the peak the NATS tables flush parts of 67 to
   3.9 k rows (`benemetrics_issue_stats` 294 parts of 67 rows, merges rewrite 40× the rows kept;
   `benemetrics_metrics` 549 parts, 105 merges, 61 s). Merge cost follows the flush rate, not the data.
   Larger NATS engine blocks or a longer flush interval is the thing to try.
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
