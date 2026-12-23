# Performance stress test

One command builds the checked-out code, starts two stacks, sends realistic
traffic at a fixed rate, browses the UI, and writes a report of what is slow.

```
bun install
bun proff/run.ts                 # build, up, load, browse, report
DURATION=600 BROWSE=480 bun proff/run.ts
bun proff/run.ts --skip-up       # reuse the running stacks
bun proff/up.ts --build          # rebuild the image after a merge, then up
bun proff/report.ts              # rebuild the report from the last run
```

Needs Docker, Bun, and a Chrome or Chromium (`Bun.WebView` drives the browsing).
Nothing in the existing compose projects is touched: the stacks are the compose
projects `proff-monitor` and `proff-sut`, on their own ports.

## The two stacks

| Stack | Role | API / UI | ClickHouse |
| --- | --- | --- | --- |
| `proff-sut` | System under test: the production image built from this checkout, with the CPU and memory limits of `docker-compose.stress.yml` | `localhost:31338` | `localhost:8133` |
| `proff-monitor` | A second, unlimited Benemetrics that receives the SUT's [self-tracking](../docs/features/self-tracking.md): its `SENTRY_DSN` and `SENTRY_DSN_FRONTEND` are two apps created in the monitor | `localhost:31339` | `localhost:8143` |

Login is a small OIDC stub (`oidc-stub.ts`, `172.17.0.1:9099`, the Docker
bridge address, so containers and the browser reach it by the same URL). Scripts
and the browser sign an admin token with its key.

## What a run does

1. `up.ts` builds `proff-benemetrics`, starts the monitor, creates its two
   self-tracking apps, starts the SUT with their DSNs, creates the SUT's three
   apps (`web` frontend, `api` backend, `ops` service), builds the UI bundle with
   external source maps and uploads it with `sentry-cli` as release `proff-<sha>`.
2. `load.ts` sends `RPS` (default 20) requests per second for `DURATION` seconds
   (default 420): browser errors whose frames point into the uploaded bundle (so
   each is symbolicated), page-load and API transactions with spans, sessions,
   replays and OTLP logs. 80 recurring error shapes follow a skewed frequency.
3. `browse.ts` opens the UI in Chrome 20 s later and walks every page of the three
   apps and the settings for `BROWSE` seconds (default 360). Each page gets 3.5 s;
   the script records the first paint, the time of the last API response and
   each API call's duration.
4. `sample.ts` records container CPU and memory, NATS consumer backlog and
   ClickHouse part counts every 2 s.
5. `report.ts` writes `reports/latest.md`: ingest latency, per-route latency with
   the share of time in Postgres, ClickHouse, Redis and NATS, the slowest
   statements, repeated statements in one request, the browser's own traces,
   page-load timings, container peaks, backlog, parts and the slowest ClickHouse
   queries, then a list of findings over fixed thresholds.

Two diagnostic probes sit beside the run, for chasing a stall: `stall.ts` hits one
heavy route at a time while timing a trivial route and ingest, and `live.ts` does
the same with the live streams held open or churned.

`reports/latest.md` is the last run's report and `reports/findings.md` is the
analysis of it. Copy `reports/latest.md` to a dated name to keep a run for comparison.

## Rerun after merging master

```
git merge master
bun proff/up.ts --build && bun proff/run.ts --skip-up
```

`docker compose -p proff-sut down -v` and the same for `proff-monitor` remove
the stacks and their data.
