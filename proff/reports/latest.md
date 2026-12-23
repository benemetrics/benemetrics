# Stress test report

Release `proff-a653580c` · run started 2026-12-23T15:14:03.895Z · ramp 20 → 200 → 1000 → 2500 → 5000 → 10000 → 20000 rps, 6 workers

## 1. Ingest (client side)

| target rps | seconds | ok rps | not sent (client cap) | p50 ms | p95 ms | p99 ms | max ms | status codes |
|---|---|---|---|---|---|---|---|---|
| 20 | 20 | 19.8 | 0 | 51 | 101 | 149 | 192 | 200: 396 |
| 200 | 20 | 199.8 | 0 | 51 | 94 | 101 | 188 | 200: 3996 |
| 1000 | 20 | 999.9 | 0 | 59 | 101 | 118 | 517 | 200: 19998 |
| 2500 | 20 | 2499.7 | 0 | 80 | 187 | 510 | 1195 | 200: 49994 |
| 5000 | 20 | 4083.6 | 18313 | 437 | 2037 | 5129 | 6840 | 200: 81672 |
| 10000 | 20 | 4069.1 | 118607 | 595 | 3232 | 5539 | 8581 | 200: 81381 |
| 20000 | 110 | 3390.3 | 1765092 | 595 | 4072 | 8790 | 15625 | 200: 372929, 503: 269, timeout: 288 |

Average CPU per stage, in percent of one core (backend is the sum of its replicas), to show which component saturates first:

| target rps | backend | lb | clickhouse | nats | postgres | rustfs | consumer |
|---|---|---|---|---|---|---|---|
| 20 | 6.7 | 0.3 | 22 | 1.7 | 1.2 | 4.0 | 1.3 |
| 200 | 22 | 2.3 | 68 | 6.3 | 6.5 | 9.4 | 9.5 |
| 1000 | 88 | 11 | 114 | 13 | 24 | 11 | 26 |
| 2500 | 260 | 29 | 141 | 20 | 46 | 29 | 28 |
| 5000 | 340 | 35 | 146 | 17 | 57 | 36 | 17 |
| 10000 | 114 | 17 | 145 | 6.9 | 16 | 49 | 4.2 |
| 20000 | 303 | 27 | 102 | 26 | 47 | 65 | 6.7 |

Per kind at the last stage (20000 rps):

| kind | n | failed | p50 ms | p95 ms | p99 ms | max ms |
|---|---|---|---|---|---|---|
| web.transaction | 92958 | 71 | 550 | 2200 | 8139 | 13765 |
| api.transaction | 93360 | 95 | 550 | 2376 | 8139 | 13766 |
| web.error | 93397 | 28 | 642 | 2566 | 8139 | 13765 |
| session | 45205 | 49 | 550 | 2376 | 8139 | 13755 |
| ops.logs | 18551 | 19 | 550 | 2376 | 8139 | 13710 |
| api.error | 18647 | 7 | 642 | 2566 | 8790 | 13754 |
| replay | 11368 | 288 | 5539 | 10253 | 12916 | 15625 |

Highest stage served in full (at least 95% accepted, p99 under 1 s): **2500 rps**. Target of the last stage: 20000 rps, accepted 3390.3 rps.

## 2. Server routes (the stack's own traces, read back through its events API, 100 requests)

| route | n | p50 ms | p95 ms | max ms | total s | spans/req | max repeat | time in |
|---|---|---|---|---|---|---|---|---|
| GET /api/apps/:appId/metrics/breakdown | 4 | 1007 | 1030 | 1030 | 2.1 | 2 | 1 | clickhouse 99% |
| GET /api/apps/:appId/metrics/series | 2 | 1005 | 1005 | 1005 | 1.1 | 2 | 1 | clickhouse 99% |
| GET /api/apps/:appId/metrics/stats | 3 | 441 | 446 | 446 | 1.0 | 2 | 1 | clickhouse 100% |
| GET /api/apps/:appId/events | 8 | 76 | 339 | 339 | 0.8 | 2 | 1 | clickhouse 96%, postgresql 0% |
| GET /api/apps/:appId/releases | 1 | 381 | 381 | 381 | 0.4 | 4 | 2 | clickhouse 98%, postgresql 1% |
| GET /api/apps/:appId/crash-free | 9 | 1.5 | 130 | 130 | 0.1 | 2 | 2 | clickhouse 92% |
| GET /api/apps/:appId/issues/ | 3 | 41 | 58 | 58 | 0.1 | 4 | 1 | clickhouse 85%, postgresql 6% |
| GET /api/apps/:appId/events/:eventId | 1 | 91 | 91 | 91 | 0.1 | 2 | 1 | clickhouse 98% |
| GET /api/apps/:appId/releases/totals | 1 | 89 | 89 | 89 | 0.1 | 3 | 2 | clickhouse 99% |
| GET /api/projects/:projectId/ | 12 | 5.9 | 8.3 | 8.3 | 0.1 | 2 | 1 | postgresql 57% |
| GET /api/apps/:appId/ | 11 | 5.1 | 15 | 15 | 0.1 | 2 | 1 | postgresql 48% |
| GET /api/notifications/dlq | 12 | 2.3 | 4.1 | 4.1 | 0.0 | 0 | 0 |  |
| GET /api/dead-events/ | 12 | 2.1 | 3.4 | 3.4 | 0.0 | 0 | 0 |  |
| GET /api/apps/:appId/events/live | 4 | 7.3 | 8.0 | 8.0 | 0.0 | 1 | 1 |  |
| GET /api/apps/:appId/issues/counts | 3 | 4.2 | 11 | 11 | 0.0 | 2 | 1 | postgresql 68% |
| GET /api/apps/:appId/issues/live | 3 | 6.4 | 8.6 | 8.6 | 0.0 | 1 | 1 |  |
| GET /api/apps/:appId/events/:eventId/issue | 1 | 17 | 17 | 17 | 0.0 | 3 | 2 | clickhouse 92% |
| GET /api/projects/:projectId/channels | 1 | 15 | 15 | 15 | 0.0 | 2 | 1 | postgresql 65% |
| GET /api/apps/:appId/metric-cards/ | 2 | 7.9 | 7.9 | 7.9 | 0.0 | 2 | 1 | postgresql 53% |
| GET /api/apps/:appId/rules | 1 | 12 | 12 | 12 | 0.0 | 2 | 1 | postgresql 39% |
| GET /api/projects/:projectId/feature-flags/segments/ | 1 | 8.8 | 8.8 | 8.8 | 0.0 | 2 | 1 | postgresql 52% |
| GET /api/projects/:projectId/feature-flags/ | 1 | 8.5 | 8.5 | 8.5 | 0.0 | 2 | 1 | postgresql 69% |
| GET /api/apps/:appId/source-map-token | 1 | 5.0 | 5.0 | 5.0 | 0.0 | 1 | 1 | postgresql 74% |
| GET /api/apps/:appId/ai-settings/ | 1 | 4.8 | 4.8 | 4.8 | 0.0 | 2 | 1 | postgresql 64% |
| GET /api/projects/:projectId/feature-flags/counts | 1 | 4.7 | 4.7 | 4.7 | 0.0 | 2 | 1 | postgresql 34% |
| GET /api/ai | 1 | 2.6 | 2.6 | 2.6 | 0.0 | 1 | 1 | postgresql 52% |

## 3. Slowest operations inside requests (by total time)

| kind | calls | total s | p50 ms | p95 ms | max ms | routes | statement |
|---|---|---|---|---|---|---|---|
| clickhouse | 4 | 2.07 | 1004 | 1024 | 1024 | 1 | `SELECT dimension AS key, count() AS count, avg(value) AS mean, quantile(0.5)(value) AS p50, quantile(0.75)(val` |
| clickhouse | 2 | 1.07 | 1001 | 1001 | 1001 | 1 | `SELECT dimension AS key, toStartOfInterval(receivedAt, INTERVAL {p} SECOND) AS bucketStart, count() AS count, ` |
| clickhouse | 3 | 0.98 | 440 | 443 | 443 | 1 | `SELECT count() AS count, avg(value) AS mean, quantile(0.5)(value) AS p50, quantile(0.75)(value) AS p75, quanti` |
| clickhouse | 8 | 0.79 | 75 | 336 | 336 | 1 | `SELECT `id`, `projectId`, `appId`, `envelopeHeader`, `envelopeItems`, `release`, `level`, `receivedAt` FROM `d` |
| clickhouse | 1 | 0.37 | 373 | 373 | 373 | 1 | `WITH listed AS MATERIALIZED ( SELECT release, min(first_seen) AS first_seen, max(last_seen) AS last_seen FROM ` |
| clickhouse | 1 | 0.13 | 129 | 129 | 129 | 1 | `SELECT sumIf(value, metric = 'session_total') + uniqExactIf((dimension, eventId), metric = 'session_started_un` |
| clickhouse | 3 | 0.12 | 36 | 49 | 49 | 1 | `SELECT * FROM ( SELECT fingerprint, uniqCombined64Merge(events) AS event_count, uniqCombined64Merge(users) AS ` |
| clickhouse | 1 | 0.09 | 89 | 89 | 89 | 1 | `SELECT `id`, `projectId`, `appId`, `envelopeHeader`, `envelopeItems`, `release`, `level`, `receivedAt` FROM `d` |
| clickhouse | 1 | 0.09 | 87 | 87 | 87 | 1 | `SELECT countIf(last_seen >= now64(3) - INTERVAL 3 DAY) AS active, countIf(last_seen < now64(3) - INTERVAL 3 DA` |
| postgresql | 12 | 0.03 | 3.1 | 5.4 | 5.4 | 1 | `select "id", "name", "description", "updated_at", (select count(*) from "active_apps" where "active_apps"."pro` |
| postgresql | 11 | 0.02 | 1.1 | 4.1 | 4.1 | 1 | `select "active_apps"."id", "active_apps"."name", "active_apps"."project_id", "active_apps"."platform", "active` |
| clickhouse | 1 | 0.02 | 15 | 15 | 15 | 1 | `SELECT fingerprint FROM `default`.`benemetrics_issue_events` FINAL WHERE appId = {p} AND eventId = {p} ORDER B` |
| postgresql | 5 | 0.01 | 2.4 | 4.9 | 4.9 | 2 | `with "app" as (select "active_apps"."project_id" from "active_apps" inner join "active_projects" on "active_pr` |
| postgresql | 3 | 0.01 | 2.6 | 9.2 | 9.2 | 1 | `select "status", count(*) from "issues" where "issues"."app_id" = $n group by "issues"."status"` |
| postgresql | 1 | 0.01 | 9.5 | 9.5 | 9.5 | 1 | `select "id", "name", "type", "project_id", "connection_id", "updated_at", case "alert_channels"."type" when $n` |
| postgresql | 2 | 0.01 | 4.0 | 4.0 | 4.0 | 1 | `select "id", "position", "label", "metric", "dimension", "summary", "format", "suffix" from "metric_cards" whe` |
| postgresql | 1 | 0.01 | 5.8 | 5.8 | 5.8 | 1 | `select "feature_flags"."id", "feature_flags"."key", "feature_flags"."description", "feature_flags"."type", "fe` |
| postgresql | 3 | 0.01 | 2.0 | 2.3 | 2.3 | 1 | `select "id", "app_id", "fingerprint", "status", "resolved_at", "last_seen", "created_at" from "issues" where (` |
| postgresql | 2 | 0.01 | 3.5 | 3.5 | 3.5 | 1 | `select "fingerprint", "status", array((select "release" from "issue_regressions" where "issue_regressions"."is` |
| postgresql | 1 | 0.00 | 4.6 | 4.6 | 4.6 | 1 | `select "alert_rules"."id", "alert_rules"."name", "alert_rules"."trigger", "alert_rules"."metric", "alert_rules` |
| postgresql | 1 | 0.00 | 4.5 | 4.5 | 4.5 | 1 | `select "id", "project_id", "name", "description", "match", coalesce((select jsonb_agg(jsonb_build_object('attr` |
| postgresql | 1 | 0.00 | 3.7 | 3.7 | 3.7 | 1 | `select "app_sdks"."token_prefix", "app_sdks"."last_used_at" from "app_sdks" inner join "active_apps" on "activ` |
| postgresql | 3 | 0.00 | 1.1 | 1.6 | 1.6 | 1 | `select "fingerprint" from "issues" where (("issues"."app_id" = $n) and ("issues"."status" in ($n))) limit $n` |
| postgresql | 1 | 0.00 | 3.1 | 3.1 | 3.1 | 1 | `select "daily_limit", "auto_min_rate"::text, "send_source" from "app_ai_settings" where "app_ai_settings"."app` |
| postgresql | 1 | 0.00 | 2.6 | 2.6 | 2.6 | 1 | `with "project" as (select "id" from "active_projects" where "active_projects"."id" = $n) select bool_or("can_w` |

## 4. Browser (self-tracking of the UI, 21 transactions)

| transaction | n | p75 duration ms | p75 LCP ms | p75 FCP ms | p75 TTFB ms |
|---|---|---|---|---|---|
| pageload /projects/:projectId/apps/:appId/performance | 3 | 1693 | 1228 | 40 | 8.4 |
| pageload /projects/:projectId/apps/:appId/events | 3 | 560 | 560 | 48 | 5.9 |
| pageload /projects/:projectId/apps/:appId/traces | 2 | 511 | 1368 | 44 | 4.9 |
| pageload /projects/:projectId/apps/:appId/events/:eventId | 2 | 410 | 452 | 56 | 6.0 |
| pageload /projects/:projectId/apps/:appId | 2 | 1138 | 1192 | 44 | 6.3 |
| pageload /projects/:projectId/flags | 1 | 9393 | 9432 | 9276 | 9087 |
| pageload /projects/:projectId/apps/:appId/settings | 1 | 176 | 188 | 40 | 5.0 |
| pageload /projects/:projectId/apps/:appId/alerts | 1 | 185 | 208 | 60 | 5.3 |
| pageload /projects/:projectId/apps/:appId/releases | 1 | 570 | 208 | 80 | 6.3 |
| pageload /projects/:projectId/apps/:appId/issues/:issueId | 1 | 293 | 336 | 44 | 6.3 |
| pageload /projects/:projectId | 1 | 1030 | 140 | 48 | 20 |
| pageload <unlabeled transaction> | 1 | 379 | 116 | 116 | 7.5 |
| navigation / | 1 | 852 | 0.0 | 0.0 | 0.0 |
| pageload /auth/callback | 1 | 435 | 296 | 296 | 232 |

## 5. Page loads driven by the browsing script (data ready = last API response of the page, from navigation start) (19 loads in 1 rounds)

| page | loads | p50 data ready ms | max data ready ms | p50 FCP ms |
|---|---|---|---|---|
| projects home | 1 | 380 | 380 | 116 |
| project | 1 | 1031 | 1031 | 48 |
| web issues | 1 | 1135 | 1135 | 44 |
| web issue (top) | 1 | 294 | 294 | 44 |
| web events | 1 | 455 | 455 | 40 |
| web events detail | 1 | 411 | 411 | 40 |
| web performance | 1 | 863 | 863 | 40 |
| web traces | 1 | 511 | 511 | 44 |
| web releases | 1 | 570 | 570 | 80 |
| web alerts | 1 | 182 | 182 | 60 |
| web settings | 1 | 174 | 174 | 40 |
| api issues | 1 | 317 | 317 | 44 |
| api events | 1 | 508 | 508 | 48 |
| api events detail | 1 | 240 | 240 | 56 |
| api performance | 1 | 1695 | 1695 | 40 |
| api traces | 1 | 502 | 502 | 40 |
| ops events | 1 | 560 | 560 | 44 |
| ops performance | 1 | 67 | 67 | 40 |
| flags | 1 | 9384 | 9384 | 9276 |

Slowest API calls seen by the browser:

| call | n | p50 ms | p95 ms | max ms |
|---|---|---|---|---|
| `/api/apps/:id/metrics/stats` | 6 | 1444 | 1544 | 1544 |
| `/api/apps/:id/crash-free` | 14 | 5.0 | 1040 | 1040 |
| `/api/apps/:id/metrics/breakdown` | 4 | 1014 | 1037 | 1037 |
| `/api/apps/:id/metrics/series` | 2 | 1017 | 1017 | 1017 |
| `/api/projects/:id/releases` | 1 | 893 | 893 | 893 |
| `/api/apps/:id/issues` | 4 | 61 | 735 | 735 |
| `/api/apps/:id/releases` | 1 | 384 | 384 | 384 |
| `/api/apps/:id/events` | 3 | 330 | 346 | 346 |
| `/api/apps/:id/metric-cards` | 2 | 174 | 174 | 174 |
| `/api/apps/:id/issues/:id` | 2 | 154 | 154 | 154 |
| `/api/apps/:id/events/:id` | 5 | 89 | 103 | 103 |
| `/api/apps/:id/releases/totals` | 1 | 92 | 92 | 92 |

## 6. Resources of the stack under test

| container | cpu avg % | cpu peak % | mem avg MiB | mem peak MiB |
|---|---|---|---|---|
| consumer | 23 | 46 | 57 | 101 |
| backend | 77 | 434 | 561 | 1049 |
| lb | 8.1 | 44 | 75 | 338 |
| rustfs | 17 | 127 | 152 | 244 |
| valkey | 3.0 | 19 | 9.4 | 14 |
| nats | 11 | 40 | 655 | 1935 |
| postgres | 22 | 72 | 116 | 175 |
| clickhouse | 67 | 223 | 457 | 748 |
| keycloak | 2.3 | 91 | 294 | 564 |

Host I/O pressure (/proc/pressure/io, "full": every runnable task blocked on I/O): 28 of 59 two-second windows had more than 0.5 s of full stall, worst 11638 ms.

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
| CONSUMERS/benemetrics-backend-consumer-events | 19924 |
| CONSUMERS/clickhouse-events | 2959 |
| CONSUMERS/clickhouse-metrics | 428 |
| CONSUMERS/clickhouse-flag-exposures | 0 |
| CONSUMERS/clickhouse-flag-metrics | 0 |
| CONSUMERS/clickhouse-llm-calls | 0 |
| CONSUMERS/clickhouse-llm-scores | 0 |
| QUEUE/benemetrics-backend-consumer-notifications | 0 |

Peak active ClickHouse parts per table:

| table | peak parts |
|---|---|
| benemetrics_events | 15 |
| benemetrics_metrics | 9 |
| benemetrics_issue_events | 7 |
| benemetrics_issue_stats | 5 |
| clickhouse_migrations | 4 |

## 7. ClickHouse queries of the stack under test (by total time)

| calls | total ms | p95 ms | max ms | avg rows read | peak mem MiB | query |
|---|---|---|---|---|---|---|
| 22 | 6780 | 1669 | 3025 | 0 | 1 | `INSERT INTO default.benemetrics_llm_hourly (projectId, appId, hour, model, feature, source, release, environment, status, calls, inputTokens, outputTokens, cach` |
| 6 | 2542 | 1014 | 1020 | 145589 | 26 | `SELECT dimension AS key, count() AS count, avg(value) AS mean, quantile(0.5)(value) AS p50, quantile(0.75)(value) AS p75, quantile(0.95)(value) AS p95, quantile` |
| 3 | 2435 | 867 | 877 | 1606864 | 27 | `SELECT stats.appId AS appId, stats.release AS release, sessions.session_count AS session_count, sessions.crashed_count AS crashed_count, trend.trend AS trend FR` |
| 6 | 1632 | 437 | 437 | 179055 | 28 | `SELECT count() AS count, avg(value) AS mean, quantile(0.5)(value) AS p50, quantile(0.75)(value) AS p75, quantile(0.95)(value) AS p95, quantile(0.99)(value) AS p` |
| 3 | 1568 | 950 | 998 | 293908 | 26 | `SELECT dimension AS key, toStartOfInterval(receivedAt, toIntervalSecond(_CAST(3600, 'UInt32'))) AS bucketStart, count() AS count, avg(value) AS mean, quantile(0` |
| 11 | 1437 | 340 | 342 | 46585 | 134 | `SELECT id, projectId, appId, envelopeHeader, envelopeItems, release, level, receivedAt FROM default.benemetrics_events FINAL WHERE (position(envelopeItems, '"ty` |
| 3 | 1254 | 698 | 721 | 747 | 10 | `SELECT * FROM (SELECT fingerprint, uniqCombined64Merge(events) AS event_count, uniqCombined64Merge(users) AS user_count, min(firstSeen) AS first_seen, max(recei` |
| 2 | 1156 | 985 | 1030 | 915402 | 18 | `SELECT sumIf(value, metric = 'session_total') + uniqExactIf((dimension, eventId), metric = 'session_started_unique') AS session_count, sumIf(value, metric = 'se` |
| 5 | 429 | 202 | 208 | 43977 | 4 | `SELECT toUInt32(count()) AS count FROM default.benemetrics_events WHERE (projectId = '01a2a377-330c-74e7-97a9-a4ae7a8d3e66') AND (receivedAt >= greatest(parseDa` |
| 5 | 376 | 90 | 91 | 765522 | 19 | `SELECT id, projectId, appId, envelopeHeader, envelopeItems, release, level, receivedAt FROM default.benemetrics_events FINAL WHERE (projectId = '01a2a377-6395-7` |
| 1 | 373 | 373 | 373 | 328616 | 25 | `WITH listed AS MATERIALIZED (SELECT release, min(first_seen) AS first_seen, max(last_seen) AS last_seen FROM (SELECT release, min(receivedAt) AS first_seen, max` |
| 2 | 167 | 138 | 144 | 747 | 5 | `SELECT * FROM (SELECT fingerprint, uniqCombined64Merge(events) AS event_count, uniqCombined64Merge(users) AS user_count, min(firstSeen) AS first_seen, max(recei` |
| 2 | 87 | 67 | 70 | 31756 | 4 | `SELECT toStartOfHour(receivedAt) AS bucket, toUInt32(uniqExact(eventId)) AS count FROM default.benemetrics_issue_events FINAL WHERE (appId = '01a2a377-63bd-7e6b` |
| 1 | 84 | 84 | 84 | 642 | 5 | `SELECT countIf(last_seen >= (now64(3) - toIntervalDay(3))) AS active, countIf(last_seen < (now64(3) - toIntervalDay(3))) AS dead, sum(event_count) AS event_coun` |
| 2 | 59 | 33 | 33 | 747 | 5 | `SELECT * FROM (SELECT fingerprint, uniqCombined64Merge(events) AS event_count, uniqCombined64Merge(users) AS user_count, min(firstSeen) AS first_seen, max(recei` |

## 8. ClickHouse background work of the stack under test

| table | new parts | avg rows per part | merges | merge time s | rows rewritten by merges | rows kept | rewrite factor |
|---|---|---|---|---|---|---|---|
| benemetrics_metrics | 550 | 3870 | 105 | 61.4 | 6606564 | 2128583 | 3× |
| benemetrics_events | 365 | 2048 | 67 | 59.1 | 958031 | 747591 | 1× |
| benemetrics_issue_stats | 294 | 67 | 58 | 3.5 | 30108 | 747 | 40× |
| benemetrics_issue_events | 294 | 674 | 57 | 17.5 | 664638 | 198103 | 3× |

## Automatic findings

- ingest holds up to 2500 rps; at 20000 rps it accepted 3390.3 rps (200: 372929, 503: 269, timeout: 288)
- at 5000 rps the load generator held 18313 requests back because 6 workers reached their in-flight cap: the server was no longer answering
- at 10000 rps the load generator held 118607 requests back because 6 workers reached their in-flight cap: the server was no longer answering
- at 20000 rps the load generator held 1765092 requests back because 6 workers reached their in-flight cap: the server was no longer answering
- route `GET /api/apps/:appId/metrics/breakdown`: p95 1030 ms over 4 requests (clickhouse 99%)
- route `GET /api/apps/:appId/metrics/series`: p95 1005 ms over 2 requests (clickhouse 99%)
- route `GET /api/apps/:appId/metrics/stats`: p95 446 ms over 3 requests (clickhouse 100%)
- route `GET /api/apps/:appId/events`: p95 339 ms over 8 requests (clickhouse 96%, postgresql 0%)
- route `GET /api/apps/:appId/releases`: p95 381 ms over 1 requests (clickhouse 98%, postgresql 1%)
- clickhouse operation p95 1024 ms (4 calls): `SELECT dimension AS key, count() AS count, avg(value) AS mean, quantile(0.5)(value) AS p50, quantile`
- clickhouse operation p95 1001 ms (2 calls): `SELECT dimension AS key, toStartOfInterval(receivedAt, INTERVAL {p} SECOND) AS bucketStart, count() `
- clickhouse operation p95 443 ms (3 calls): `SELECT count() AS count, avg(value) AS mean, quantile(0.5)(value) AS p50, quantile(0.75)(value) AS p`
- clickhouse operation p95 336 ms (8 calls): `SELECT `id`, `projectId`, `appId`, `envelopeHeader`, `envelopeItems`, `release`, `level`, `receivedA`
- clickhouse operation p95 373 ms (1 calls): `WITH listed AS MATERIALIZED ( SELECT release, min(first_seen) AS first_seen, max(last_seen) AS last_`
- clickhouse operation p95 129 ms (1 calls): `SELECT sumIf(value, metric = 'session_total') + uniqExactIf((dimension, eventId), metric = 'session_`
- the host disk stalled every task for over 0.5 s in 28 of 59 sample windows: fsync-bound components (NATS JetStream, Postgres, ClickHouse) and ingest acks stall with it
- NATS consumer `CONSUMERS/benemetrics-backend-consumer-events` peaked at 19924 undelivered messages
- NATS consumer `CONSUMERS/clickhouse-events` peaked at 2959 undelivered messages