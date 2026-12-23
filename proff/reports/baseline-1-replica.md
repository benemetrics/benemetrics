# Stress test report

Release `proff-bd722780` · run started 2026-12-23T15:50:12.514Z · ramp 20 → 200 → 1000 → 2500 → 5000 → 10000 → 20000 rps, 6 workers

## 1. Ingest (client side)

| target rps | seconds | ok rps | not sent (client cap) | p50 ms | p95 ms | p99 ms | max ms | status codes |
|---|---|---|---|---|---|---|---|---|
| 20 | 20 | 19.8 | 0 | 80 | 94 | 94 | 98 | 200: 396 |
| 200 | 20 | 199.8 | 0 | 55 | 94 | 101 | 483 | 200: 3996 |
| 1000 | 20 | 999.9 | 0 | 59 | 101 | 109 | 517 | 200: 19998 |
| 2500 | 20 | 2251.3 | 4970 | 1188 | 1746 | 2037 | 2533 | 200: 45026 |
| 5000 | 20 | 2337.5 | 53246 | 1386 | 2037 | 2376 | 6494 | 200: 46750 |
| 10000 | 20 | 2333.6 | 153319 | 1386 | 2200 | 6461 | 7637 | 200: 46672 |
| 20000 | 110 | 2016 | 1978214 | 1497 | 2993 | 6461 | 9612 | 200: 221759 |

Average CPU per stage, in percent of one core (backend is the sum of its replicas), to show which component saturates first:

| target rps | backend | lb | clickhouse | nats | postgres | rustfs | consumer |
|---|---|---|---|---|---|---|---|
| 20 | 2.0 | 0.3 | 22 | 1.1 | 2.4 | 2.8 | 2.6 |
| 200 | 11 | 2.0 | 55 | 3.2 | 5.1 | 7.4 | 6.3 |
| 1000 | 58 | 9.6 | 86 | 8.0 | 23 | 9.3 | 28 |
| 2500 | 98 | 16 | 119 | 10 | 35 | 19 | 30 |
| 5000 | 108 | 13 | 81 | 8.7 | 31 | 18 | 21 |
| 10000 | 58 | 7.9 | 58 | 6.2 | 18 | 16 | 10 |
| 20000 | 98 | 16 | 78 | 8.7 | 21 | 25 | 11 |

Per kind at the last stage (20000 rps):

| kind | n | failed | p50 ms | p95 ms | p99 ms | max ms |
|---|---|---|---|---|---|---|
| ops.logs | 11039 | 0 | 1284 | 2376 | 2993 | 4993 |
| api.transaction | 55605 | 0 | 1386 | 2566 | 3232 | 5052 |
| session | 26503 | 0 | 1386 | 2566 | 2993 | 5051 |
| web.error | 55330 | 0 | 1617 | 2771 | 3491 | 6162 |
| replay | 6612 | 0 | 6461 | 7536 | 7536 | 9612 |
| api.error | 11267 | 0 | 1497 | 2566 | 3232 | 4985 |
| web.transaction | 55403 | 0 | 1386 | 2566 | 2993 | 5052 |

Highest stage served in full (at least 95% accepted, p99 under 1 s): **1000 rps**. Target of the last stage: 20000 rps, accepted 2016 rps.

## 2. Server routes (the stack's own traces, read back through its events API, 9 requests)

| route | n | p50 ms | p95 ms | max ms | total s | spans/req | max repeat | time in |
|---|---|---|---|---|---|---|---|---|
| GET /api/projects/:projectId/apps | 2 | 3784 | 3784 | 3784 | 6.5 | 3 | 1 | postgresql 19% |
| GET /api/apps/:appId/issues/ | 1 | 3141 | 3141 | 3141 | 3.1 | 3 | 1 | clickhouse 51%, postgresql 22% |
| GET /api/projects/:projectId/ | 2 | 998 | 998 | 998 | 1.6 | 2 | 1 | postgresql 12% |
| GET /api/projects/ | 1 | 582 | 582 | 582 | 0.6 | 1 | 1 | postgresql 86% |
| GET /api/apps/:appId/ | 1 | 539 | 539 | 539 | 0.5 | 2 | 1 | postgresql 4% |
| GET /api/dead-events/ | 1 | 474 | 474 | 474 | 0.5 | 0 | 0 |  |
| GET /api/notifications/dlq | 1 | 450 | 450 | 450 | 0.4 | 0 | 0 |  |

## 3. Slowest operations inside requests (by total time)

| kind | calls | total s | p50 ms | p95 ms | max ms | routes | statement |
|---|---|---|---|---|---|---|---|
| clickhouse | 1 | 1.61 | 1613 | 1613 | 1613 | 1 | `SELECT * FROM ( SELECT fingerprint, uniqCombined64Merge(events) AS event_count, uniqCombined64Merge(users) AS ` |
| postgresql | 2 | 1.07 | 897 | 897 | 897 | 1 | `select "id", "name", "project_id", "platform", "allowed_origins", "repo_url", "repo_branch", replace("public_k` |
| postgresql | 1 | 0.68 | 683 | 683 | 683 | 1 | `select "id", "app_id", "fingerprint", "status", "resolved_at", "last_seen", "created_at" from "issues" where (` |
| postgresql | 1 | 0.50 | 503 | 503 | 503 | 1 | `with "scope" as (select "project_id", bool_or("can_write") as "writable" from ((select "l"."project_id", "perm` |
| postgresql | 2 | 0.19 | 109 | 109 | 109 | 1 | `select "id", "name", "description", "updated_at", (select count(*) from "active_apps" where "active_apps"."pro` |
| postgresql | 1 | 0.17 | 173 | 173 | 173 | 1 | `with "project" as (select "id" from "active_projects" where "active_projects"."id" = $n) select bool_or("can_w` |
| postgresql | 1 | 0.02 | 20 | 20 | 20 | 1 | `select "active_apps"."id", "active_apps"."name", "active_apps"."project_id", "active_apps"."platform", "active` |

## 4. Browser (self-tracking of the UI, 14 transactions)

| transaction | n | p75 duration ms | p75 LCP ms | p75 FCP ms | p75 TTFB ms |
|---|---|---|---|---|---|
| pageload /projects/:projectId/apps/:appId/events | 2 | 12927 | 1972 | 1520 | 303 |
| pageload /projects/:projectId/apps/:appId | 2 | 7171 | 3472 | 1492 | 880 |
| pageload /projects/:projectId/apps/:appId/events/:eventId | 1 | 8828 | 8808 | 6240 | 113 |
| pageload /projects/:projectId/apps/:appId/settings | 1 | 4276 | 1680 | 192 | 123 |
| pageload /projects/:projectId/apps/:appId/alerts | 1 | 3386 | 3416 | 372 | 184 |
| pageload /projects/:projectId/apps/:appId/releases | 1 | 6782 | 6816 | 560 | 377 |
| pageload /projects/:projectId/apps/:appId/traces | 1 | 5699 | 4228 | 2652 | 2149 |
| pageload /projects/:projectId/apps/:appId/issues/:issueId | 1 | 5413 | 2240 | 508 | 422 |
| pageload /projects/:projectId | 1 | 4124 | 2624 | 540 | 470 |
| pageload <unlabeled transaction> | 1 | 4363 | 2608 | 2608 | 605 |
| navigation / | 1 | 1000 | 0.0 | 0.0 | 0.0 |
| pageload /auth/callback | 1 | 2343 | 1376 | 1376 | 774 |

## 5. Page loads driven by the browsing script (data ready = last API response of the page, from navigation start) (13 loads in 1 rounds)

| page | loads | p50 data ready ms | max data ready ms | p50 FCP ms |
|---|---|---|---|---|
| projects home | 1 | 4370 | 4370 | 2608 |
| project | 1 | 3962 | 3962 | 540 |
| web issues | 1 | 4986 | 4986 | 1492 |
| web issue (top) | 1 | 2191 | 2191 | 508 |
| web events | 1 | 3812 | 3812 | 640 |
| web performance | 1 | 3295 | 3295 | 1084 |
| web traces | 1 | 5469 | 5469 | 2652 |
| web releases | 1 | 1796 | 1796 | 560 |
| web alerts | 1 | 3385 | 3385 | 372 |
| web settings | 1 | 3475 | 3475 | 192 |
| api issues | 1 | 3129 | 3129 | 564 |
| api events | 1 | 2971 | 2971 | 1520 |
| api events detail | 1 | 8829 | 8829 | 6240 |

Slowest API calls seen by the browser:

| call | n | p50 ms | p95 ms | max ms |
|---|---|---|---|---|
| `/api/apps/:id` | 11 | 1168 | 2156 | 2156 |
| `/api/apps/:id/crash-free` | 8 | 1125 | 1887 | 1887 |
| `/api/apps/:id/issues/:id` | 1 | 1858 | 1858 | 1858 |
| `/api/apps/:id/ai-settings` | 1 | 1843 | 1843 | 1843 |
| `/api/apps/:id/issues/counts` | 2 | 1725 | 1725 | 1725 |
| `/api/projects/:id/events/count` | 3 | 1356 | 1706 | 1706 |
| `/api/projects/:id` | 12 | 1202 | 1643 | 1643 |
| `/api/projects/:id/duplication` | 1 | 1642 | 1642 | 1642 |
| `/api/apps/:id/rules` | 1 | 1447 | 1447 | 1447 |
| `/api/projects/:id/channels` | 1 | 1445 | 1445 | 1445 |
| `/api/alert-connections` | 1 | 1432 | 1432 | 1432 |
| `/api/tracker` | 2 | 1426 | 1426 | 1426 |

## 6. Resources of the stack under test

| container | cpu avg % | cpu peak % | mem avg MiB | mem peak MiB |
|---|---|---|---|---|
| consumer | 14 | 34 | 93 | 206 |
| backend | 57 | 124 | 239 | 408 |
| lb | 8.9 | 33 | 151 | 341 |
| rustfs | 17 | 80 | 137 | 203 |
| postgres | 17 | 39 | 63 | 95 |
| nats | 6.2 | 16 | 669 | 1197 |
| valkey | 2.8 | 11 | 8.0 | 8.9 |
| clickhouse | 65 | 194 | 342 | 465 |
| keycloak | 1.9 | 36 | 268 | 637 |

Host I/O pressure (/proc/pressure/io, "full": every runnable task blocked on I/O): 41 of 49 two-second windows had more than 0.5 s of full stall, worst 8411 ms.

CPU throttling by the container limit (cumulative since start):

| container | cpu.max | throttled periods | periods | throttled s |
|---|---|---|---|---|
| backend | max 100000 | 0 | 0 | 0 |
| clickhouse | max 100000 | 0 | 0 | 0 |
| postgres | max 100000 | 0 | 0 | 0 |
| consumer | max 100000 | 0 | 0 | 0 |
| valkey | max 100000 | 0 | 0 | 0 |

Peak NATS consumer backlog (pending + unacked):

| consumer | peak messages |
|---|---|
| CONSUMERS/benemetrics-backend-consumer-events | 2138 |
| CONSUMERS/clickhouse-events | 171 |
| CONSUMERS/clickhouse-metrics | 19 |
| CONSUMERS/clickhouse-flag-exposures | 0 |
| CONSUMERS/clickhouse-flag-metrics | 0 |
| CONSUMERS/clickhouse-llm-calls | 0 |
| CONSUMERS/clickhouse-llm-scores | 0 |
| QUEUE/benemetrics-backend-consumer-notifications | 0 |

Peak active ClickHouse parts per table:

| table | peak parts |
|---|---|
| benemetrics_events | 12 |
| benemetrics_metrics | 9 |
| benemetrics_issue_events | 6 |
| benemetrics_issue_stats | 5 |
| clickhouse_migrations | 4 |

## 7. ClickHouse queries of the stack under test (by total time)

| calls | total ms | p95 ms | max ms | avg rows read | peak mem MiB | query |
|---|---|---|---|---|---|---|
| 3 | 16640 | 5940 | 5966 | 663026 | 16 | `SELECT stats.appId AS appId, stats.release AS release, sessions.session_count AS session_count, sessions.crashed_count AS crashed_count, trend.trend AS trend FR` |
| 3 | 7987 | 3723 | 3797 | 691 | 6 | `SELECT * FROM (SELECT fingerprint, uniqCombined64Merge(events) AS event_count, uniqCombined64Merge(users) AS user_count, min(firstSeen) AS first_seen, max(recei` |
| 3 | 6419 | 3208 | 3252 | 142873 | 21 | `SELECT dimension AS key, count() AS count, avg(value) AS mean, quantile(0.5)(value) AS p50, quantile(0.75)(value) AS p75, quantile(0.95)(value) AS p95, quantile` |
| 7 | 6179 | 3669 | 4964 | 0 | 0 | `INSERT INTO default.benemetrics_llm_hourly (projectId, appId, hour, model, feature, source, release, environment, status, calls, inputTokens, outputTokens, cach` |
| 4 | 4308 | 2539 | 2724 | 59120 | 144 | `SELECT id, projectId, appId, envelopeHeader, envelopeItems, release, level, receivedAt FROM default.benemetrics_events FINAL WHERE (position(envelopeItems, '"ty` |
| 4 | 3779 | 2305 | 2524 | 116972 | 21 | `SELECT count() AS count, avg(value) AS mean, quantile(0.5)(value) AS p50, quantile(0.75)(value) AS p75, quantile(0.95)(value) AS p95, quantile(0.99)(value) AS p` |
| 1 | 3639 | 3639 | 3639 | 153340 | 24 | `WITH listed AS MATERIALIZED (SELECT release, min(first_seen) AS first_seen, max(last_seen) AS last_seen FROM (SELECT release, min(receivedAt) AS first_seen, max` |
| 1 | 2884 | 2884 | 2884 | 292296 | 20 | `SELECT dimension AS key, toStartOfInterval(receivedAt, toIntervalSecond(_CAST(3600, 'UInt32'))) AS bucketStart, count() AS count, avg(value) AS mean, quantile(0` |
| 1 | 2495 | 2495 | 2495 | 667 | 5 | `SELECT countIf(last_seen >= (now64(3) - toIntervalDay(3))) AS active, countIf(last_seen < (now64(3) - toIntervalDay(3))) AS dead, sum(event_count) AS event_coun` |
| 2 | 1869 | 1759 | 1851 | 821 | 5 | `SELECT * FROM (SELECT fingerprint, uniqCombined64Merge(events) AS event_count, uniqCombined64Merge(users) AS user_count, min(firstSeen) AS first_seen, max(recei` |
| 2 | 1636 | 1423 | 1490 | 512161 | 13 | `SELECT sumIf(value, metric = 'session_total') + uniqExactIf((dimension, eventId), metric = 'session_started_unique') AS session_count, sumIf(value, metric = 'se` |
| 5 | 636 | 366 | 409 | 21999 | 4 | `SELECT toUInt32(count()) AS count FROM default.benemetrics_events WHERE (projectId = '01a2a398-7d66-747e-b147-93add7850bb9') AND (receivedAt >= greatest(parseDa` |
| 1 | 518 | 518 | 518 | 487 | 5 | `SELECT * FROM (SELECT fingerprint, uniqCombined64Merge(events) AS event_count, uniqCombined64Merge(users) AS user_count, min(firstSeen) AS first_seen, max(recei` |
| 2 | 322 | 176 | 178 | 16794 | 4 | `SELECT toStartOfHour(receivedAt) AS bucket, toUInt32(uniqExact(eventId)) AS count FROM default.benemetrics_issue_events FINAL WHERE (appId = '01a2a398-7dd9-7119` |
| 1 | 211 | 211 | 211 | 25522 | 5 | `SELECT eventId, messageId, receivedAt, title, level, release, environment, user, replayId FROM default.benemetrics_issue_events FINAL WHERE (appId = '01a2a398-7` |

## 8. ClickHouse background work of the stack under test

| table | new parts | avg rows per part | merges | merge time s | rows rewritten by merges | rows kept | rewrite factor |
|---|---|---|---|---|---|---|---|
| benemetrics_metrics | 500 | 2647 | 95 | 25 | 5273698 | 1323368 | 4× |
| benemetrics_events | 392 | 1180 | 69 | 31.9 | 1024225 | 462439 | 2× |
| benemetrics_issue_stats | 377 | 79 | 79 | 3.1 | 47431 | 272 | 174× |
| benemetrics_issue_events | 377 | 307 | 78 | 7.8 | 997592 | 115691 | 9× |

## Automatic findings

- ingest holds up to 1000 rps; at 20000 rps it accepted 2016 rps (200: 221759)
- at 2500 rps the load generator held 4970 requests back because 6 workers reached their in-flight cap: the server was no longer answering
- at 5000 rps the load generator held 53246 requests back because 6 workers reached their in-flight cap: the server was no longer answering
- at 10000 rps the load generator held 153319 requests back because 6 workers reached their in-flight cap: the server was no longer answering
- at 20000 rps the load generator held 1978214 requests back because 6 workers reached their in-flight cap: the server was no longer answering
- route `GET /api/projects/:projectId/apps`: p95 3784 ms over 2 requests (postgresql 19%)
- route `GET /api/apps/:appId/issues/`: p95 3141 ms over 1 requests (clickhouse 51%, postgresql 22%)
- route `GET /api/projects/:projectId/`: p95 998 ms over 2 requests (postgresql 12%)
- route `GET /api/projects/`: p95 582 ms over 1 requests (postgresql 86%)
- route `GET /api/apps/:appId/`: p95 539 ms over 1 requests (postgresql 4%)
- route `GET /api/dead-events/`: p95 474 ms over 1 requests ()
- route `GET /api/notifications/dlq`: p95 450 ms over 1 requests ()
- clickhouse operation p95 1613 ms (1 calls): `SELECT * FROM ( SELECT fingerprint, uniqCombined64Merge(events) AS event_count, uniqCombined64Merge(`
- postgresql operation p95 897 ms (2 calls): `select "id", "name", "project_id", "platform", "allowed_origins", "repo_url", "repo_branch", replace`
- postgresql operation p95 683 ms (1 calls): `select "id", "app_id", "fingerprint", "status", "resolved_at", "last_seen", "created_at" from "issue`
- postgresql operation p95 503 ms (1 calls): `with "scope" as (select "project_id", bool_or("can_write") as "writable" from ((select "l"."project_`
- postgresql operation p95 109 ms (2 calls): `select "id", "name", "description", "updated_at", (select count(*) from "active_apps" where "active_`
- postgresql operation p95 173 ms (1 calls): `with "project" as (select "id" from "active_projects" where "active_projects"."id" = $n) select bool`
- the host disk stalled every task for over 0.5 s in 41 of 49 sample windows: fsync-bound components (NATS JetStream, Postgres, ClickHouse) and ingest acks stall with it
- NATS consumer `CONSUMERS/benemetrics-backend-consumer-events` peaked at 2138 undelivered messages