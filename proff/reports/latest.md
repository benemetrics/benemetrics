# Stress test report

Release `proff-bd722780` · run started 2026-12-23T16:02:36.109Z · ramp 20 → 200 → 1000 → 2500 → 5000 → 10000 → 20000 rps, 6 workers

## 1. Ingest (client side)

| target rps | seconds | ok rps | not sent (client cap) | p50 ms | p95 ms | p99 ms | max ms | status codes |
|---|---|---|---|---|---|---|---|---|
| 20 | 20 | 19.8 | 0 | 59 | 74 | 74 | 171 | 200: 396 |
| 200 | 20 | 199.8 | 0 | 59 | 101 | 101 | 159 | 200: 3996 |
| 1000 | 20 | 999.9 | 0 | 74 | 109 | 174 | 589 | 200: 19998 |
| 2500 | 20 | 1951.8 | 10960 | 1386 | 2200 | 2566 | 5961 | 200: 39037 |
| 5000 | 20 | 1842.8 | 63140 | 1746 | 3232 | 3770 | 7568 | 200: 36855 |
| 10000 | 20 | 1952.5 | 160942 | 1886 | 2566 | 2993 | 5526 | 200: 39049 |
| 20000 | 110 | 1827.5 | 1998941 | 1617 | 3491 | 6978 | 12291 | 200: 201028, timeout: 17 |

Average CPU per stage, in percent of one core (backend is the sum of its replicas), to show which component saturates first:

| target rps | backend | lb | clickhouse | nats | postgres | rustfs | consumer |
|---|---|---|---|---|---|---|---|
| 20 | 2.4 | 0.2 | 46 | 1.1 | 1.5 | 3.4 | 1.0 |
| 200 | 15 | 2.2 | 95 | 3.6 | 6.8 | 9.9 | 9.9 |
| 1000 | 61 | 10 | 92 | 8.9 | 23 | 11 | 25 |
| 2500 | 99 | 21 | 107 | 11 | 34 | 18 | 26 |
| 5000 | 107 | 18 | 74 | 11 | 25 | 13 | 13 |
| 10000 | 110 | 0.9 | 74 | 7.9 | 35 | 20 | 21 |
| 20000 | 90 | 11 | 69 | 9.1 | 22 | 20 | 11 |

Per kind at the last stage (20000 rps):

| kind | n | failed | p50 ms | p95 ms | p99 ms | max ms |
|---|---|---|---|---|---|---|
| web.error | 50344 | 0 | 1746 | 3232 | 6461 | 7250 |
| api.transaction | 50467 | 0 | 1617 | 2771 | 6461 | 7137 |
| web.transaction | 50134 | 0 | 1617 | 2993 | 6461 | 7118 |
| api.error | 9948 | 0 | 1617 | 2771 | 6461 | 7262 |
| session | 24169 | 0 | 1617 | 2771 | 5983 | 7116 |
| replay | 6095 | 17 | 6461 | 8139 | 11073 | 12291 |
| ops.logs | 9888 | 0 | 1386 | 2771 | 5983 | 7096 |

Highest stage served in full (at least 95% accepted, p99 under 1 s): **1000 rps**. Target of the last stage: 20000 rps, accepted 1827.5 rps.

## 2. Server routes (the stack's own traces, read back through its events API, 42 requests)

| route | n | p50 ms | p95 ms | max ms | total s | spans/req | max repeat | time in |
|---|---|---|---|---|---|---|---|---|
| GET /api/apps/:appId/crash-free | 6 | 1.6 | 3810 | 3810 | 3.9 | 2 | 2 | clickhouse 81% |
| GET /api/apps/:appId/ | 5 | 2.6 | 1216 | 1216 | 1.2 | 2 | 1 | postgresql 8% |
| GET /api/projects/:projectId/ | 5 | 3.0 | 1215 | 1215 | 1.2 | 2 | 1 | postgresql 9% |
| GET /api/apps/:appId/releases | 1 | 665 | 665 | 665 | 0.7 | 4 | 2 | clickhouse 95%, postgresql 2% |
| GET /api/alert-connections/ | 1 | 438 | 438 | 438 | 0.4 | 1 | 1 | postgresql 82% |
| GET /api/tracker/ | 1 | 438 | 438 | 438 | 0.4 | 1 | 1 | postgresql 35% |
| GET /api/apps/:appId/releases/totals | 1 | 186 | 186 | 186 | 0.2 | 3 | 2 | clickhouse 99% |
| GET /api/apps/:appId/issues/ | 2 | 44 | 44 | 44 | 0.1 | 4 | 1 | clickhouse 86%, postgresql 6% |
| GET /api/apps/:appId/rules | 1 | 33 | 33 | 33 | 0.0 | 2 | 1 | postgresql 14% |
| GET /api/projects/:projectId/channels | 1 | 31 | 31 | 31 | 0.0 | 2 | 1 | postgresql 3% |
| GET /api/notifications/dlq | 5 | 2.5 | 3.8 | 3.8 | 0.0 | 0 | 0 |  |
| GET /api/apps/:appId/events/live | 1 | 12 | 12 | 12 | 0.0 | 1 | 1 |  |
| GET /api/dead-events/ | 5 | 1.8 | 4.1 | 4.1 | 0.0 | 0 | 0 |  |
| GET /api/apps/:appId/issues/counts | 2 | 6.5 | 6.5 | 6.5 | 0.0 | 2 | 1 | postgresql 73% |
| GET /api/apps/:appId/ai-settings/ | 1 | 6.2 | 6.2 | 6.2 | 0.0 | 2 | 1 | postgresql 16% |
| GET /api/apps/:appId/source-map-token | 1 | 4.8 | 4.8 | 4.8 | 0.0 | 1 | 1 | postgresql 42% |
| GET /api/apps/:appId/issues/live | 2 | 2.4 | 2.4 | 2.4 | 0.0 | 1 | 1 |  |
| GET /api/ai | 1 | 1.6 | 1.6 | 1.6 | 0.0 | 1 | 1 | postgresql 33% |

## 3. Slowest operations inside requests (by total time)

| kind | calls | total s | p50 ms | p95 ms | max ms | routes | statement |
|---|---|---|---|---|---|---|---|
| clickhouse | 2 | 3.20 | 3068 | 3068 | 3068 | 1 | `SELECT sumIf(value, metric = 'session_total') + uniqExactIf((dimension, eventId), metric = 'session_started_un` |
| clickhouse | 1 | 0.63 | 631 | 631 | 631 | 1 | `WITH listed AS MATERIALIZED ( SELECT release, min(first_seen) AS first_seen, max(last_seen) AS last_seen FROM ` |
| postgresql | 1 | 0.36 | 359 | 359 | 359 | 1 | `select "id", "name", "type" from "alert_connections" order by "alert_connections"."id" desc limit $n` |
| clickhouse | 1 | 0.19 | 185 | 185 | 185 | 1 | `SELECT countIf(last_seen >= now64(3) - INTERVAL 3 DAY) AS active, countIf(last_seen < now64(3) - INTERVAL 3 DA` |
| postgresql | 1 | 0.16 | 155 | 155 | 155 | 1 | `select "connections"."type", "connection_jira_config"."site_url" from "connections" left join "connection_jira` |
| postgresql | 5 | 0.11 | 1.8 | 97 | 97 | 1 | `select "id", "name", "description", "updated_at", (select count(*) from "active_apps" where "active_apps"."pro` |
| postgresql | 5 | 0.10 | 0.9 | 97 | 97 | 1 | `select "active_apps"."id", "active_apps"."name", "active_apps"."project_id", "active_apps"."platform", "active` |
| clickhouse | 2 | 0.06 | 37 | 37 | 37 | 1 | `SELECT * FROM ( SELECT fingerprint, uniqCombined64Merge(events) AS event_count, uniqCombined64Merge(users) AS ` |
| postgresql | 2 | 0.02 | 15 | 15 | 15 | 1 | `select "fingerprint", "status", array((select "release" from "issue_regressions" where "issue_regressions"."is` |
| postgresql | 2 | 0.01 | 5.1 | 5.1 | 5.1 | 1 | `select "status", count(*) from "issues" where "issues"."app_id" = $n group by "issues"."status"` |
| postgresql | 1 | 0.00 | 4.6 | 4.6 | 4.6 | 1 | `select "alert_rules"."id", "alert_rules"."name", "alert_rules"."trigger", "alert_rules"."metric", "alert_rules` |
| postgresql | 2 | 0.00 | 1.4 | 1.4 | 1.4 | 1 | `select "id", "app_id", "fingerprint", "status", "resolved_at", "last_seen", "created_at" from "issues" where (` |
| postgresql | 1 | 0.00 | 2.2 | 2.2 | 2.2 | 1 | `with "app" as (select "active_apps"."project_id" from "active_apps" inner join "active_projects" on "active_pr` |
| postgresql | 1 | 0.00 | 2.0 | 2.0 | 2.0 | 1 | `select "app_sdks"."token_prefix", "app_sdks"."last_used_at" from "app_sdks" inner join "active_apps" on "activ` |
| postgresql | 2 | 0.00 | 1.2 | 1.2 | 1.2 | 1 | `select "fingerprint" from "issues" where (("issues"."app_id" = $n) and ("issues"."status" in ($n))) limit $n` |
| postgresql | 1 | 0.00 | 1.0 | 1.0 | 1.0 | 1 | `select "id", "name", "type", "project_id", "connection_id", "updated_at", case "alert_channels"."type" when $n` |
| postgresql | 1 | 0.00 | 1.0 | 1.0 | 1.0 | 1 | `select "daily_limit", "auto_min_rate"::text, "send_source" from "app_ai_settings" where "app_ai_settings"."app` |
| postgresql | 1 | 0.00 | 0.5 | 0.5 | 0.5 | 1 | `select "base_url", "model", ("ai_connection"."api_key" is not null) from "ai_connection"` |

## 4. Browser (self-tracking of the UI, 18 transactions)

| transaction | n | p75 duration ms | p75 LCP ms | p75 FCP ms | p75 TTFB ms |
|---|---|---|---|---|---|
| pageload /projects/:projectId/apps/:appId/traces | 2 | 1635 | 1632 | 48 | 5.2 |
| pageload /projects/:projectId/apps/:appId/performance | 2 | 1218 | 5144 | 4036 | 3996 |
| pageload /projects/:projectId/apps/:appId/events/:eventId | 2 | 2376 | 2056 | 1340 | 41 |
| pageload /projects/:projectId/apps/:appId/events | 2 | 4316 | 3552 | 996 | 435 |
| pageload /projects/:projectId/apps/:appId | 2 | 5205 | 3152 | 196 | 61 |
| pageload /projects/:projectId/apps/:appId/settings | 1 | 172 | 188 | 52 | 4.0 |
| pageload /projects/:projectId/apps/:appId/alerts | 1 | 163 | 200 | 36 | 3.3 |
| pageload /projects/:projectId/apps/:appId/releases | 1 | 1034 | 1060 | 1024 | 3.0 |
| pageload /projects/:projectId/apps/:appId/issues/:issueId | 1 | 10195 | 2528 | 992 | 733 |
| pageload /projects/:projectId | 1 | 4305 | 2868 | 460 | 222 |
| pageload <unlabeled transaction> | 1 | 9107 | 2364 | 2364 | 630 |
| navigation / | 1 | 1001 | 0.0 | 0.0 | 0.0 |
| pageload /auth/callback | 1 | 3660 | 2424 | 2424 | 1140 |

## 5. Page loads driven by the browsing script (data ready = last API response of the page, from navigation start) (16 loads in 1 rounds)

| page | loads | p50 data ready ms | max data ready ms | p50 FCP ms |
|---|---|---|---|---|
| projects home | 1 | 6338 | 6338 | 2364 |
| project | 1 | 3786 | 3786 | 460 |
| web issues | 1 | 1507 | 1507 | 196 |
| web issue (top) | 1 | 3427 | 3427 | 992 |
| web events | 1 | 4318 | 4318 | 996 |
| web events detail | 1 | 1866 | 1866 | 1340 |
| web performance | 1 | 4857 | 4857 | 4036 |
| web traces | 1 | 455 | 455 | 48 |
| web releases | 1 | 1024 | 1024 | 1024 |
| web alerts | 1 | 163 | 163 | 36 |
| web settings | 1 | 172 | 172 | 52 |
| api issues | 1 | 274 | 274 | 44 |
| api events | 1 | 378 | 378 | 36 |
| api events detail | 1 | 2376 | 2376 | 44 |
| api performance | 1 | 992 | 992 | 44 |
| api traces | 1 | 1635 | 1635 | 40 |

Slowest API calls seen by the browser:

| call | n | p50 ms | p95 ms | max ms |
|---|---|---|---|---|
| `/api/projects/:id/events/count` | 3 | 2658 | 2876 | 2876 |
| `/api/projects/:id/apps` | 3 | 1591 | 2843 | 2843 |
| `/api/apps/:id` | 14 | 5.0 | 2455 | 2455 |
| `/api/projects/:id/duplication` | 1 | 2210 | 2210 | 2210 |
| `/api/projects/:id` | 15 | 7.0 | 2189 | 2189 |
| `/api/notifications/dlq` | 16 | 6.0 | 1406 | 1406 |
| `/api/dead-events` | 16 | 5.0 | 1406 | 1406 |
| `/api/apps/:id/events/:id` | 6 | 361 | 1111 | 1111 |
| `/api/apps/:id/events/:id/issue` | 2 | 1095 | 1095 | 1095 |
| `/api/apps/:id/issues/:id` | 2 | 1076 | 1076 | 1076 |
| `/api/projects` | 1 | 989 | 989 | 989 |
| `/api/apps/:id/crash-free` | 13 | 3.0 | 922 | 922 |

## 6. Resources of the stack under test

| container | cpu avg % | cpu peak % | mem avg MiB | mem peak MiB |
|---|---|---|---|---|
| consumer | 14 | 41 | 113 | 168 |
| backend | 54 | 121 | 217 | 398 |
| lb | 6.9 | 30 | 111 | 339 |
| rustfs | 17 | 64 | 141 | 208 |
| nats | 6.5 | 17 | 657 | 1026 |
| valkey | 2.2 | 9.8 | 7.5 | 8.3 |
| postgres | 17 | 45 | 61 | 89 |
| clickhouse | 61 | 187 | 426 | 607 |
| keycloak | 3.0 | 78 | 205 | 616 |

Host I/O pressure (/proc/pressure/io, "full": every runnable task blocked on I/O): 48 of 57 two-second windows had more than 0.5 s of full stall, worst 7467 ms.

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
| CONSUMERS/benemetrics-backend-consumer-events | 1908 |
| CONSUMERS/clickhouse-events | 122 |
| CONSUMERS/clickhouse-metrics | 22 |
| CONSUMERS/clickhouse-flag-exposures | 0 |
| CONSUMERS/clickhouse-flag-metrics | 0 |
| CONSUMERS/clickhouse-llm-calls | 0 |
| CONSUMERS/clickhouse-llm-scores | 0 |
| QUEUE/benemetrics-backend-consumer-notifications | 0 |

Peak active ClickHouse parts per table:

| table | peak parts |
|---|---|
| benemetrics_events | 12 |
| benemetrics_metrics | 10 |
| benemetrics_issue_stats | 6 |
| benemetrics_issue_events | 6 |
| clickhouse_migrations | 4 |

## 7. ClickHouse queries of the stack under test (by total time)

| calls | total ms | p95 ms | max ms | avg rows read | peak mem MiB | query |
|---|---|---|---|---|---|---|
| 3 | 7993 | 2723 | 2724 | 797715 | 20 | `SELECT stats.appId AS appId, stats.release AS release, sessions.session_count AS session_count, sessions.crashed_count AS crashed_count, trend.trend AS trend FR` |
| 7 | 4638 | 1899 | 2210 | 403605 | 9 | `SELECT id, projectId, appId, envelopeHeader, envelopeItems, release, level, receivedAt FROM default.benemetrics_events FINAL WHERE (projectId = '01a2a3a3-c68e-7` |
| 3 | 3460 | 2118 | 2235 | 475 | 5 | `SELECT * FROM (SELECT fingerprint, uniqCombined64Merge(events) AS event_count, uniqCombined64Merge(users) AS user_count, min(firstSeen) AS first_seen, max(recei` |
| 3 | 3276 | 2875 | 3187 | 16594 | 4 | `SELECT toStartOfHour(receivedAt) AS bucket, toUInt32(uniqExact(eventId)) AS count FROM default.benemetrics_issue_events FINAL WHERE (appId = '01a2a3a3-c6b9-7f33` |
| 6 | 2497 | 583 | 583 | 134336 | 26 | `SELECT count() AS count, avg(value) AS mean, quantile(0.5)(value) AS p50, quantile(0.75)(value) AS p75, quantile(0.95)(value) AS p95, quantile(0.99)(value) AS p` |
| 2 | 2229 | 2001 | 2099 | 510592 | 15 | `SELECT sumIf(value, metric = 'session_total') + uniqExactIf((dimension, eventId), metric = 'session_started_unique') AS session_count, sumIf(value, metric = 'se` |
| 2 | 1339 | 1046 | 1088 | 70682 | 4 | `SELECT fingerprint FROM default.benemetrics_issue_events FINAL WHERE (appId = '01a2a3a3-c6b9-7f33-95ef-fead272ef220') AND (eventId = '05000000000000000000000000` |
| 4 | 1273 | 375 | 382 | 154931 | 23 | `SELECT dimension AS key, count() AS count, avg(value) AS mean, quantile(0.5)(value) AS p50, quantile(0.75)(value) AS p75, quantile(0.95)(value) AS p95, quantile` |
| 4 | 1129 | 693 | 767 | 67489 | 209 | `SELECT id, projectId, appId, envelopeHeader, envelopeItems, release, level, receivedAt FROM default.benemetrics_events FINAL WHERE (position(envelopeItems, '"ty` |
| 3 | 1104 | 925 | 1022 | 341 | 7 | `SELECT * FROM (SELECT fingerprint, uniqCombined64Merge(events) AS event_count, uniqCombined64Merge(users) AS user_count, min(firstSeen) AS first_seen, max(recei` |
| 8 | 795 | 324 | 380 | 0 | 0 | `INSERT INTO default.benemetrics_llm_hourly (projectId, appId, hour, model, feature, source, release, environment, status, calls, inputTokens, outputTokens, cach` |
| 2 | 671 | 394 | 401 | 305766 | 21 | `SELECT dimension AS key, toStartOfInterval(receivedAt, toIntervalSecond(_CAST(3600, 'UInt32'))) AS bucketStart, count() AS count, avg(value) AS mean, quantile(0` |
| 1 | 632 | 632 | 632 | 211362 | 24 | `WITH listed AS MATERIALIZED (SELECT release, min(first_seen) AS first_seen, max(last_seen) AS last_seen FROM (SELECT release, min(receivedAt) AS first_seen, max` |
| 3 | 589 | 515 | 571 | 21995 | 5 | `SELECT eventId, messageId, receivedAt, title, level, release, environment, user, replayId FROM default.benemetrics_issue_events FINAL WHERE (appId = '01a2a3a3-c` |
| 3 | 389 | 326 | 360 | 26060 | 4 | `SELECT toUInt32(count()) AS count FROM default.benemetrics_events WHERE (projectId = '01a2a3a3-c68e-72a4-98f1-32d41b6f2f48') AND (receivedAt >= greatest(parseDa` |

## 8. ClickHouse background work of the stack under test

| table | new parts | avg rows per part | merges | merge time s | rows rewritten by merges | rows kept | rewrite factor |
|---|---|---|---|---|---|---|---|
| benemetrics_metrics | 492 | 2377 | 94 | 21.4 | 4328049 | 1169549 | 4× |
| benemetrics_events | 362 | 1129 | 65 | 38.6 | 851486 | 408661 | 2× |
| benemetrics_issue_stats | 336 | 79 | 76 | 2.2 | 43519 | 268 | 162× |
| benemetrics_issue_events | 336 | 305 | 75 | 7.7 | 1017179 | 102602 | 10× |

## Automatic findings

- ingest holds up to 1000 rps; at 20000 rps it accepted 1827.5 rps (200: 201028, timeout: 17)
- at 2500 rps the load generator held 10960 requests back because 6 workers reached their in-flight cap: the server was no longer answering
- at 5000 rps the load generator held 63140 requests back because 6 workers reached their in-flight cap: the server was no longer answering
- at 10000 rps the load generator held 160942 requests back because 6 workers reached their in-flight cap: the server was no longer answering
- at 20000 rps the load generator held 1998941 requests back because 6 workers reached their in-flight cap: the server was no longer answering
- route `GET /api/apps/:appId/crash-free`: p95 3810 ms over 6 requests (clickhouse 81%)
- route `GET /api/apps/:appId/`: p95 1216 ms over 5 requests (postgresql 8%)
- route `GET /api/projects/:projectId/`: p95 1215 ms over 5 requests (postgresql 9%)
- route `GET /api/apps/:appId/releases`: p95 665 ms over 1 requests (clickhouse 95%, postgresql 2%)
- route `GET /api/alert-connections/`: p95 438 ms over 1 requests (postgresql 82%)
- route `GET /api/tracker/`: p95 438 ms over 1 requests (postgresql 35%)
- clickhouse operation p95 3068 ms (2 calls): `SELECT sumIf(value, metric = 'session_total') + uniqExactIf((dimension, eventId), metric = 'session_`
- clickhouse operation p95 631 ms (1 calls): `WITH listed AS MATERIALIZED ( SELECT release, min(first_seen) AS first_seen, max(last_seen) AS last_`
- postgresql operation p95 359 ms (1 calls): `select "id", "name", "type" from "alert_connections" order by "alert_connections"."id" desc limit $n`
- clickhouse operation p95 185 ms (1 calls): `SELECT countIf(last_seen >= now64(3) - INTERVAL 3 DAY) AS active, countIf(last_seen < now64(3) - INT`
- postgresql operation p95 155 ms (1 calls): `select "connections"."type", "connection_jira_config"."site_url" from "connections" left join "conne`
- the host disk stalled every task for over 0.5 s in 48 of 57 sample windows: fsync-bound components (NATS JetStream, Postgres, ClickHouse) and ingest acks stall with it
- NATS consumer `CONSUMERS/benemetrics-backend-consumer-events` peaked at 1908 undelivered messages