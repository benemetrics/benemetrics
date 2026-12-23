# Performance stress test

One command builds the checked-out code, starts one real stack (Keycloak login,
one API behind nginx, a consumer, Postgres, Valkey, ClickHouse, NATS,
RustFS), ramps ingest from 20 to 20,000 requests per second, browses the UI
while it runs, and writes a report of what is slow.

```
bun install
bun proff/run.ts                 # build, up, ramp, browse, report
STAGES=20,1000,5000 bun proff/run.ts --skip-up
bun proff/up.ts --build          # rebuild the image after a merge, then up
bun proff/report.ts              # rebuild the report from the last run
```

Needs Docker, Bun, and a Chrome or Chromium (`Bun.WebView` drives the browsing).
The stack is the compose project `proff`, on its own ports (API and UI
`localhost:31338`, ClickHouse `8133`, NATS monitor `8232`, Keycloak `18080`).
The repo's own compose files are not touched; `proff/compose.yml` overrides ports,
adds the nginx `lb` and works around the consumer command (see findings).

## One stack, the real login

Keycloak runs from the stock `benemetrics` realm. Scripts get a token with the
password grant (demo user), the browser logs in through the Keycloak form. The
issuer is `http://172.17.0.1:18080/realms/benemetrics` (the Docker bridge address,
so containers and the browser reach it by the same URL). The script only widens the
client's redirect URIs to `*` and enables the password grant.

The stack reports on itself: `up.ts` creates a "Benemetrics self-tracking" project
with a backend and a frontend app and starts the backend with their DSNs. The report
reads those traces back through the stack's own events API; no second stack.

Memory limits come from `compose.unlimited.yml` (no CPU limit), so the limit that
shows is the machine. `LIMITS=stress` uses the repo's `docker-compose.stress.yml`
instead (1 CPU per component). `REPLICAS` sets the number of API replicas (default 1: one API has to carry the whole ramp).

## What a run does

1. `up.ts` builds `proff-benemetrics`, starts Keycloak and the stack, creates the
   self-tracking apps, creates "Proff Shop" (`web` frontend, `api` backend, `ops`
   service), builds the UI bundle with external source maps and uploads it with
   `sentry-cli` as release `proff-<sha>`.
2. `load.ts` ramps through `STAGES` (default `20,200,1000,2500,5000,10000,20000`
   rps), `STAGE_SECONDS` each (20), and holds the last for `HOLD` more seconds (90).
   It sends straight to the nginx container, not through Docker's published-port proxy,
   with raw keep-alive sockets in Bun workers (`load-worker.ts`): `fetch` opens a
   connection per request and collapses past ~60 concurrent requests. Traffic:
   browser errors whose frames point into the uploaded bundle (so each is
   symbolicated), page-load and API transactions with spans, sessions, replays and
   OTLP logs; 80 recurring error shapes with skewed frequency. When a worker reaches
   its connection cap the request is counted as "not sent": the server stopped answering.
3. `browse.ts` logs in and walks every page of the three apps and the settings for
   `BROWSE` seconds (default 90), 3.5 s a page, recording first paint and each API
   call's duration, while ingest is at its highest stage.
4. `sample.ts` records container CPU/memory, NATS consumer backlog, ClickHouse parts
   and host I/O pressure every ~2 s.
5. `report.ts` writes `reports/latest.md`: per-stage ingest and CPU, the highest
   stage served in full, per-route latency with the share of time per datastore,
   slowest spans, browser traces, page loads, resources, backlog, ClickHouse
   queries and background merges, then findings over fixed thresholds.

`stall.ts` and `live.ts` are diagnostic probes for chasing a stall.
`reports/latest.md` is the last report and `reports/findings.md` the analysis of it.

## Profile the API

`PROFILE=1 bun proff/up.ts` runs the backend from source under `bun --cpu-prof` (`compose.profile.yml`;
the checkout is mounted, profiles land in `.state/prof/`). Send load (`STAGES=1500 STAGE_SECONDS=60 HOLD=0
bun proff/load.ts`), `docker stop -t 30 proff-backend-1` to write the profile, then
`bun proff/rollup.ts .state/prof/<file>.cpuprofile` for CPU time by area. The profiler slows the process, so
read the shares as a ranking, not as absolute microseconds. `bun proff/bench.ts` measures accepted rps and API CPU
per request at `RATES` (default 1000,4000) on the running stack, the number to compare before and after a change.

## Rerun after merging master

```
git merge master
bun proff/up.ts --build && bun proff/run.ts --skip-up
```

Stop everything and delete the data:
`docker ps -aq --filter label=com.docker.compose.project=proff | xargs docker rm -fv`

## Remote deployment (Helm on k3s in an Incus container)

`proff/helm-values.yaml` deploys the chart with the locally built image (`pullPolicy: Never`, imported with `docker save | incus exec <ct> -- k3s ctr images import -`) and capped resources. Seed and load from another machine:

```
PROFF_HOST=<laptop ip reachable from the cluster> PROFF_BASE_URL=http://<incus host>:31339 PROFF_CLICKHOUSE=http://<incus host>:31340 bun proff/remote.ts
PROFF_CPU_STAT_CMD='ssh root@<incus host> "incus exec <ct> -- k3s kubectl exec deploy/bm-benemetrics-backend -- cat /sys/fs/cgroup/cpu.stat"' bun proff/bench.ts
```

`PROFF_HOST` is the host of the Keycloak that runs in the local compose stack; it has to match the chart's `oidc.issuer`.

Lower ClickHouse memory on the remote cluster (about 785 Mi down to 415 Mi at idle): `proff/clickhouse-lowmem.xml` is mounted next to the chart's config as a second ConfigMap (`kubectl create configmap proff-ch-lowmem --from-file=lowmem.xml=proff/clickhouse-lowmem.xml`, then add it as a volume and a `config.d/lowmem.xml` subPath mount on the `bm-benemetrics-clickhouse` StatefulSet). It caps the server at 1 GiB, shrinks the mark caches and removes the system log tables that are only needed for diagnosis. Do not lower `background_pool_size`: ClickHouse refuses to start (`number_of_free_entries_in_pool_to_execute_mutation` is 20).
