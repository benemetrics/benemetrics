# Stress test report

Release `proff-5141a411` · run started 2026-12-23T13:50:46.429Z · 20 rps for 420s (8399 requests)

## 1. Ingest (client side, 20 rps target)

| kind | n | failed | p50 ms | p95 ms | p99 ms | max ms | KiB |
|---|---|---|---|---|---|---|---|
| web.error | 2151 | 0 | 57 | 329 | 2234 | 5240 | 5977 |
| web.transaction | 2121 | 0 | 56 | 357 | 2188 | 5189 | 4396 |
| session | 954 | 0 | 58 | 428 | 1888 | 4889 | 332 |
| ops.logs | 455 | 0 | 52 | 196 | 1837 | 4340 | 477 |
| api.error | 435 | 0 | 54 | 188 | 1417 | 3891 | 352 |
| api.transaction | 2053 | 0 | 56 | 547 | 2191 | 4991 | 10968 |
| replay | 230 | 0 | 93 | 2329 | 3960 | 5697 | 1691 |

Client event-loop lag: max 2282 ms, 2 stalls over 250 ms. Seconds with a request over 1 s: 162s (3210 ms, browsing web releases), 163s (1536 ms, browsing web releases), 166s (2863 ms, browsing web alerts), 172s (1816 ms, browsing web settings), 173s (1167 ms, browsing web settings), 192s (3135 ms, browsing api traces), 209s (1102 ms, browsing flags), 210s (1052 ms, browsing notifications), 215s (2049 ms, browsing settings permissions), 216s (2013 ms, browsing settings permissions), 217s (1115 ms, browsing settings permissions), 234s (1877 ms, browsing project), 235s (2329 ms, browsing project), 266s (2603 ms, browsing web traces), 268s (1866 ms, browsing web releases), 279s (2468 ms, browsing web settings), 280s (1821 ms, browsing web settings), 292s (1288 ms, browsing api events detail), 297s (3241 ms, browsing api performance), 312s (3960 ms, browsing ops performance), 313s (3807 ms, browsing ops performance), 314s (2558 ms, browsing flags), 315s (1060 ms, browsing flags), 362s (5697 ms, browsing web performance), 363s (5088 ms, browsing web performance), 364s (4089 ms, browsing web performance), 365s (3090 ms, browsing web performance), 366s (2089 ms, browsing web performance), 367s (1089 ms, browsing web traces), 376s (2256 ms, browsing web releases), 377s (1605 ms, browsing web alerts), 417s (1540 ms, browsing idle).

## 2. Server routes (self-tracking traces of the SUT API, 676 requests)

| route | n | p50 ms | p95 ms | max ms | total s | spans/req | max repeat | time in |
|---|---|---|---|---|---|---|---|---|
| GET /api/projects/:projectId/ | 64 | 1.9 | 9.3 | 3702 | 5.7 | 2 | 1 | postgresql 91% |
| GET /api/apps/:appId/ | 57 | 1.8 | 8.0 | 4400 | 5.0 | 2 | 1 | postgresql 15% |
| GET /api/apps/:appId/metrics/stats | 51 | 14 | 418 | 885 | 3.8 | 2 | 1 | clickhouse 99% |
| GET /api/apps/:appId/metrics/breakdown | 42 | 14 | 57 | 902 | 1.8 | 2 | 1 | clickhouse 97% |
| GET /api/apps/:appId/releases | 4 | 600 | 763 | 763 | 1.7 | 3 | 1 | clickhouse 99%, postgresql 0% |
| GET /api/projects/:projectId/duplication | 4 | 9.0 | 1423 | 1423 | 1.4 | 2 | 1 | postgresql 69% |
| GET /api/notifications/dlq | 83 | 1.2 | 2.6 | 904 | 1.0 | 0 | 0 |  |
| GET /api/apps/:appId/metrics/series | 21 | 24 | 85 | 88 | 0.7 | 2 | 1 | clickhouse 98% |
| GET /api/apps/:appId/crash-free | 51 | 0.7 | 16 | 592 | 0.7 | 2 | 2 | clickhouse 95% |
| GET /api/dead-events/ | 80 | 1.1 | 2.6 | 436 | 0.5 | 0 | 0 |  |
| GET /api/apps/:appId/issues/ | 15 | 17 | 74 | 74 | 0.4 | 4 | 1 | clickhouse 86%, postgresql 6% |
| GET /api/apps/:appId/events | 10 | 29 | 54 | 54 | 0.3 | 2 | 1 | clickhouse 97% |
| GET /api/apps/:appId/events/:eventId | 11 | 11 | 53 | 53 | 0.2 | 2 | 1 | clickhouse 96% |
| GET /api/projects/:projectId/events/count | 8 | 14 | 88 | 88 | 0.2 | 2 | 1 | clickhouse 95% |
| GET /api/projects/:projectId/releases | 4 | 71 | 141 | 141 | 0.2 | 6 | 4 | clickhouse 269% |
| GET /api/apps/:appId/releases/totals | 4 | 62 | 87 | 87 | 0.2 | 3 | 2 | clickhouse 98% |
| GET /api/apps/:appId/issues/:id | 4 | 60 | 63 | 63 | 0.1 | 3 | 1 | clickhouse 95%, postgresql 1% |
| GET /api/apps/:appId/events/:eventId/issue | 7 | 7.7 | 51 | 51 | 0.1 | 3 | 2 | clickhouse 96% |
| GET /api/apps/:appId/issues/:id/histogram | 4 | 52 | 67 | 67 | 0.1 | 4 | 2 | clickhouse 95%, postgresql 2% |
| GET /api/apps/:appId/events/live | 20 | 2.6 | 6.9 | 6.9 | 0.1 | 1 | 1 |  |
| GET /api/projects/:projectId/apps | 8 | 3.7 | 23 | 23 | 0.1 | 2 | 1 | postgresql 63% |
| GET /api/apps/:appId/issues/live | 14 | 2.3 | 14 | 14 | 0.0 | 1 | 1 |  |
| GET /api/projects/:projectId/channels | 8 | 4.1 | 13 | 13 | 0.0 | 2 | 1 | postgresql 60% |
| GET /api/apps/:appId/issues/counts | 16 | 1.8 | 4.9 | 4.9 | 0.0 | 2 | 1 | postgresql 31% |
| GET /api/apps/:appId/issues/:id/events | 4 | 8.4 | 10 | 10 | 0.0 | 3 | 2 | clickhouse 83% |
| POST /api/projects/:projectId/apps | 3 | 3.3 | 19 | 19 | 0.0 | 2 | 1 | postgresql 70% |
| GET /api/projects/ | 4 | 5.5 | 11 | 11 | 0.0 | 1 | 1 | postgresql 64% |
| GET /api/permissions/grants | 3 | 1.6 | 17 | 17 | 0.0 | 1 | 1 | postgresql 54% |
| GET /api/apps/:appId/metric-cards/ | 10 | 1.6 | 5.8 | 5.8 | 0.0 | 2 | 1 | postgresql 40% |
| GET /api/apps/:appId/ai-settings/ | 4 | 4.2 | 7.2 | 7.2 | 0.0 | 2 | 1 | postgresql 27% |
| GET /api/tracker/ | 8 | 1.6 | 4.6 | 4.6 | 0.0 | 1 | 1 | postgresql 61% |
| GET /api/alert-connections/ | 4 | 3.0 | 3.6 | 3.6 | 0.0 | 1 | 1 | postgresql 67% |
| GET /api/apps/:appId/rules | 4 | 2.0 | 5.8 | 5.8 | 0.0 | 2 | 1 | postgresql 50% |
| POST /api/apps/:appId/source-map-token/rotate | 1 | 11 | 11 | 11 | 0.0 | 1 | 1 | postgresql 50% |
| GET /api/permissions/rules | 3 | 2.3 | 6.1 | 6.1 | 0.0 | 1 | 1 | postgresql 32% |
| GET /api/projects/:projectId/feature-flags/counts | 3 | 1.7 | 6.8 | 6.8 | 0.0 | 2 | 1 | postgresql 36% |
| POST /api/projects/ | 1 | 9.3 | 9.3 | 9.3 | 0.0 | 1 | 1 | postgresql 64% |
| PATCH /api/apps/:appId/ | 1 | 8.5 | 8.5 | 8.5 | 0.0 | 3 | 1 | postgresql 41% |
| GET /api/apps/:appId/source-map-token | 4 | 1.7 | 3.4 | 3.4 | 0.0 | 1 | 1 | postgresql 57% |
| GET /api/projects/:projectId/feature-flags/segments/ | 3 | 2.4 | 3.9 | 3.9 | 0.0 | 2 | 1 | postgresql 63% |
| GET /api/projects/:projectId/feature-flags/ | 3 | 1.7 | 4.8 | 4.8 | 0.0 | 2 | 1 | postgresql 54% |
| GET /api/settings/connections/ | 3 | 2.5 | 3.4 | 3.4 | 0.0 | 1 | 1 | postgresql 23% |
| GET /api/ai | 8 | 0.7 | 1.3 | 1.3 | 0.0 | 1 | 1 | postgresql 30% |
| GET /api/settings/alert-connections/ | 3 | 1.3 | 3.3 | 3.3 | 0.0 | 1 | 1 | postgresql 27% |
| GET /api/settings/ai/providers | 3 | 1.9 | 2.1 | 2.1 | 0.0 | 0 | 0 |  |
| GET /api/jobs/ | 3 | 0.9 | 2.1 | 2.1 | 0.0 | 1 | 1 | postgresql 50% |
| GET /api/settings/ai/ | 3 | 1.1 | 1.3 | 1.3 | 0.0 | 1 | 1 | postgresql 57% |

## 3. Slowest operations inside requests (by total time)

| kind | calls | total s | p50 ms | p95 ms | max ms | routes | statement |
|---|---|---|---|---|---|---|---|
| postgresql | 64 | 5.18 | 0.7 | 3.1 | 3701 | 1 | `select "id", "name", "description", "updated_at", (select count(*) from "active_apps" where "active_apps"."pro` |
| clickhouse | 51 | 3.76 | 13 | 417 | 885 | 1 | `SELECT count() AS count, avg(value) AS mean, quantile(0.5)(value) AS p50, quantile(0.75)(value) AS p75, quanti` |
| clickhouse | 4 | 1.73 | 598 | 761 | 761 | 1 | `WITH listed AS MATERIALIZED ( SELECT release, min(first_seen) AS first_seen, max(last_seen) AS last_seen FROM ` |
| clickhouse | 42 | 1.71 | 13 | 56 | 901 | 1 | `SELECT dimension AS key, count() AS count, avg(value) AS mean, quantile(0.5)(value) AS p50, quantile(0.75)(val` |
| postgresql | 4 | 0.99 | 6.8 | 983 | 983 | 1 | `select (select count(*) from "active_apps" where "active_apps"."project_id" = $n), (select count(*) from "acti` |
| postgresql | 57 | 0.73 | 0.5 | 1.5 | 699 | 1 | `select "active_apps"."id", "active_apps"."name", "active_apps"."project_id", "active_apps"."platform", "active` |
| clickhouse | 21 | 0.72 | 23 | 84 | 87 | 1 | `SELECT dimension AS key, toStartOfInterval(receivedAt, INTERVAL {p} SECOND) AS bucketStart, count() AS count, ` |
| clickhouse | 3 | 0.64 | 38 | 591 | 591 | 1 | `SELECT sumIf(value, metric = 'session_total') + uniqExactIf((dimension, eventId), metric = 'session_started_un` |
| clickhouse | 6 | 0.58 | 132 | 140 | 140 | 1 | `SELECT stats.appId AS appId, stats.release AS release, sessions.session_count AS session_count, sessions.crash` |
| clickhouse | 19 | 0.44 | 15 | 67 | 67 | 2 | `SELECT * FROM ( SELECT fingerprint, uniqCombined64Merge(events) AS event_count, uniqCombined64Merge(users) AS ` |
| clickhouse | 10 | 0.29 | 28 | 54 | 54 | 1 | `SELECT `id`, `projectId`, `appId`, `envelopeHeader`, `envelopeItems`, `release`, `level`, `receivedAt` FROM `d` |
| clickhouse | 11 | 0.23 | 11 | 52 | 52 | 1 | `SELECT `id`, `projectId`, `appId`, `envelopeHeader`, `envelopeItems`, `release`, `level`, `receivedAt` FROM `d` |
| clickhouse | 8 | 0.22 | 13 | 86 | 86 | 1 | `SELECT toUInt32(count()) AS count FROM `default`.`benemetrics_events` WHERE projectId = {p} AND receivedAt >= ` |
| clickhouse | 2 | 0.15 | 86 | 86 | 86 | 1 | `SELECT countIf(last_seen >= now64(3) - INTERVAL 3 DAY) AS active, countIf(last_seen < now64(3) - INTERVAL 3 DA` |
| clickhouse | 7 | 0.14 | 6.8 | 50 | 50 | 1 | `SELECT fingerprint FROM `default`.`benemetrics_issue_events` FINAL WHERE appId = {p} AND eventId = {p} ORDER B` |
| clickhouse | 4 | 0.14 | 50 | 64 | 64 | 1 | `SELECT toStartOfHour(receivedAt) AS bucket, toUInt32(uniqExact(eventId)) AS count FROM `default`.`benemetrics_` |
| postgresql | 8 | 0.03 | 2.1 | 19 | 19 | 1 | `select "id", "name", "project_id", "platform", "allowed_origins", "repo_url", "repo_branch", replace("public_k` |
| postgresql | 8 | 0.03 | 1.3 | 11 | 11 | 1 | `select "id", "name", "type", "project_id", "connection_id", "updated_at", case "alert_channels"."type" when $n` |
| clickhouse | 4 | 0.03 | 6.3 | 9.1 | 9.1 | 1 | `SELECT eventId, messageId, receivedAt, title, level, release, environment, user, replayId FROM `default`.`bene` |
| postgresql | 4 | 0.02 | 3.0 | 8.5 | 8.5 | 1 | `with "scope" as (select "project_id", bool_or("can_write") as "writable" from ((select "l"."project_id", "perm` |
| postgresql | 15 | 0.01 | 0.8 | 1.9 | 1.9 | 1 | `select "id", "app_id", "fingerprint", "status", "resolved_at", "last_seen", "created_at" from "issues" where (` |
| postgresql | 4 | 0.01 | 4.0 | 4.7 | 4.7 | 2 | `with "app" as (select "active_apps"."project_id" from "active_apps" inner join "active_projects" on "active_pr` |
| postgresql | 3 | 0.01 | 1.7 | 8.2 | 8.2 | 1 | `with "app" as (insert into "apps" ("project_id", "name", "platform") select "id", $n as "name", $n as "platfor` |
| postgresql | 3 | 0.01 | 0.8 | 9.4 | 9.4 | 1 | `select "id", "identity_id", "label", "is_enabled", "can_write", "updated_at", (select count(*) from "permissio` |
| postgresql | 16 | 0.01 | 0.6 | 1.6 | 1.6 | 1 | `select "status", count(*) from "issues" where "issues"."app_id" = $n group by "issues"."status"` |

## 4. Browser (self-tracking of the UI, 80 transactions)

| transaction | n | p75 duration ms | p75 LCP ms | p75 FCP ms | p75 TTFB ms |
|---|---|---|---|---|---|
| pageload /projects/:projectId/apps/:appId/events | 10 | 418 | 180 | 36 | 3.0 |
| pageload /projects/:projectId/apps/:appId/performance | 10 | 3652 | 188 | 36 | 2.8 |
| pageload /projects/:projectId/apps/:appId | 7 | 143 | 184 | 36 | 3.1 |
| pageload /projects/:projectId/apps/:appId/events/:eventId | 7 | 153 | 148 | 88 | 3.0 |
| pageload /projects/:projectId/apps/:appId/traces | 7 | 400 | 432 | 40 | 3.2 |
| pageload /projects/:projectId/apps/:appId/settings | 4 | 107 | 128 | 40 | 3.8 |
| pageload <unlabeled transaction> | 4 | 382 | 112 | 112 | 3.1 |
| pageload /projects/:projectId | 4 | 2033 | 1976 | 56 | 7.5 |
| pageload /projects/:projectId/apps/:appId/issues/:issueId | 4 | 1998 | 2036 | 1884 | 3.0 |
| pageload /projects/:projectId/apps/:appId/releases | 4 | 2623 | 2644 | 44 | 3.1 |
| pageload /projects/:projectId/apps/:appId/alerts | 4 | 108 | 136 | 36 | 2.7 |
| pageload /projects/:projectId/flags | 3 | 822 | 840 | 788 | 734 |
| pageload /notifications | 3 | 1313 | 64 | 64 | 34 |
| pageload /settings/permissions | 3 | 149 | 80 | 80 | 28 |
| pageload /settings/jobs | 3 | 76 | 80 | 36 | 3.0 |
| pageload /settings/integrations | 3 | 194 | 204 | 156 | 122 |

## 5. Page loads driven by the browsing script (data ready = last API response of the page, from navigation start) (80 loads in 4 rounds)

| page | loads | p50 data ready ms | max data ready ms | p50 FCP ms |
|---|---|---|---|---|
| projects home | 4 | 130 | 357 | 84 |
| project | 4 | 225 | 2034 | 32 |
| web issues | 4 | 1096 | 3148 | 36 |
| web issue (top) | 4 | 171 | 1998 | 44 |
| web events | 4 | 142 | 146 | 32 |
| web events detail | 4 | 153 | 155 | 88 |
| web performance | 4 | 2216 | 2288 | 36 |
| web traces | 4 | 399 | 1327 | 40 |
| web releases | 4 | 699 | 2623 | 36 |
| web alerts | 4 | 94 | 108 | 28 |
| web settings | 4 | 102 | 108 | 32 |
| api issues | 3 | 101 | 127 | 28 |
| api events | 3 | 124 | 128 | 32 |
| api events detail | 3 | 125 | 134 | 40 |
| api performance | 3 | 2150 | 2415 | 32 |
| api traces | 3 | 118 | 401 | 28 |
| ops events | 3 | 419 | 420 | 32 |
| ops performance | 3 | 2728 | 2734 | 36 |
| flags | 3 | 69 | 817 | 52 |
| notifications | 3 | 116 | 1299 | 40 |
| settings permissions | 3 | 92 | 144 | 52 |
| settings jobs | 3 | 54 | 59 | 32 |
| settings integrations | 3 | 83 | 195 | 32 |

Slowest API calls seen by the browser:

| call | n | p50 ms | p95 ms | max ms |
|---|---|---|---|---|
| `/api/apps/:id/metrics/series` | 13 | 60 | 2361 | 2361 |
| `/api/apps/:id/metrics/breakdown` | 26 | 35 | 2339 | 2346 |
| `/api/apps/:id/metric-cards` | 7 | 4.0 | 2286 | 2286 |
| `/api/projects/:id/duplication` | 4 | 13 | 1883 | 1883 |
| `/api/apps/:id/releases` | 4 | 602 | 764 | 764 |
| `/api/apps/:id/metrics/stats` | 33 | 60 | 426 | 438 |
| `/api/projects/:id/releases` | 4 | 73 | 142 | 142 |
| `/api/projects/:id/events/count` | 8 | 16 | 90 | 90 |
| `/api/apps/:id/releases/totals` | 4 | 65 | 88 | 88 |
| `/api/apps/:id/issues/:id/histogram` | 4 | 54 | 70 | 70 |
| `/api/apps/:id/issues/:id` | 4 | 62 | 65 | 65 |
| `/api/apps/:id/events` | 10 | 31 | 56 | 56 |

## 6. Resources of the stack under test

| container | cpu avg % | cpu peak % | mem avg MiB | mem peak MiB |
|---|---|---|---|---|
| consumer | 0.9 | 6.1 | 30 | 41 |
| backend | 2.0 | 7.1 | 82 | 128 |
| rustfs | 3.1 | 7.9 | 29 | 59 |
| postgres | 0.5 | 6.0 | 73 | 91 |
| nats | 0.9 | 1.6 | 58 | 84 |
| clickhouse | 46 | 103 | 478 | 633 |
| valkey | 0.5 | 5.4 | 7.4 | 8.6 |

Host I/O pressure (/proc/pressure/io, "full": every runnable task blocked on I/O): 97 of 109 two-second windows had more than 0.5 s of full stall, worst 4234 ms.

CPU throttling by the container limit (cumulative since start):

| container | cpu.max | throttled periods | periods | throttled s |
|---|---|---|---|---|
| backend | 100000 100000 | 0 | 4311 | 0 |
| clickhouse | 100000 100000 | 1537 | 5467 | 97 |
| postgres | 100000 100000 | 1 | 2377 | 0 |
| consumer | max 100000 | 0 | 0 | 0 |
| valkey | 50000 100000 | 6 | 1947 | 0 |

Peak NATS consumer backlog (pending + unacked):

| consumer | peak messages |
|---|---|
| CONSUMERS/clickhouse-events | 72 |
| CONSUMERS/benemetrics-backend-consumer-events | 56 |
| CONSUMERS/clickhouse-metrics | 42 |
| CONSUMERS/clickhouse-flag-exposures | 0 |
| CONSUMERS/clickhouse-flag-metrics | 0 |
| CONSUMERS/clickhouse-llm-calls | 0 |
| CONSUMERS/clickhouse-llm-scores | 0 |
| QUEUE/benemetrics-backend-consumer-notifications | 0 |

Peak active ClickHouse parts per table:

| table | peak parts |
|---|---|
| benemetrics_metrics | 7 |
| benemetrics_events | 7 |
| benemetrics_issue_events | 7 |
| benemetrics_issue_stats | 6 |
| clickhouse_migrations | 4 |

## 7. ClickHouse queries of the stack under test (by total time)

| calls | total ms | p95 ms | max ms | avg rows read | peak mem MiB | query |
|---|---|---|---|---|---|---|
| 51 | 3128 | 414 | 655 | 6451 | 4 | `SELECT count() AS count, avg(value) AS mean, quantile(0.5)(value) AS p50, quantile(0.75)(value) AS p75, quantile(0.95)(value) AS p95, quantile(0.99)(value) AS p` |
| 4 | 1731 | 737 | 761 | 8842 | 11 | `WITH listed AS MATERIALIZED (SELECT release, min(first_seen) AS first_seen, max(last_seen) AS last_seen FROM (SELECT release, min(receivedAt) AS first_seen, max` |
| 42 | 1267 | 47 | 671 | 5701 | 3 | `SELECT dimension AS key, count() AS count, avg(value) AS mean, quantile(0.5)(value) AS p50, quantile(0.75)(value) AS p75, quantile(0.95)(value) AS p95, quantile` |
| 21 | 671 | 82 | 85 | 11805 | 4 | `SELECT dimension AS key, toStartOfInterval(receivedAt, toIntervalSecond(_CAST(3600, 'UInt32'))) AS bucketStart, count() AS count, avg(value) AS mean, quantile(0` |
| 3 | 638 | 534 | 589 | 14032 | 4 | `SELECT sumIf(value, metric = 'session_total') + uniqExactIf((dimension, eventId), metric = 'session_started_unique') AS session_count, sumIf(value, metric = 'se` |
| 6 | 594 | 136 | 138 | 15672 | 6 | `SELECT stats.appId AS appId, stats.release AS release, sessions.session_count AS session_count, sessions.crashed_count AS crashed_count, trend.trend AS trend FR` |
| 10 | 264 | 47 | 48 | 5911 | 27 | `SELECT id, projectId, appId, envelopeHeader, envelopeItems, release, level, receivedAt FROM default.benemetrics_events FINAL WHERE (position(envelopeItems, '"ty` |
| 10 | 229 | 78 | 121 | 0 | 0 | `INSERT INTO default.benemetrics_llm_hourly (projectId, appId, hour, model, feature, source, release, environment, status, calls, inputTokens, outputTokens, cach` |
| 8 | 183 | 67 | 82 | 1 | 3 | `SELECT toUInt32(count()) AS count FROM default.benemetrics_events WHERE (projectId = '01a2a32b-237d-7126-9b77-2b7c6f086954') AND (receivedAt >= greatest(parseDa` |
| 11 | 174 | 44 | 48 | 4713 | 3 | `SELECT id, projectId, appId, envelopeHeader, envelopeItems, release, level, receivedAt FROM default.benemetrics_events FINAL WHERE (projectId = '01a2a32b-237d-7` |
| 14 | 173 | 28 | 35 | 86 | 4 | `SELECT * FROM (SELECT fingerprint, uniqCombined64Merge(events) AS event_count, uniqCombined64Merge(users) AS user_count, min(firstSeen) AS first_seen, max(recei` |
| 2 | 142 | 82 | 83 | 176 | 3 | `SELECT countIf(last_seen >= (now64(3) - toIntervalDay(3))) AS active, countIf(last_seen < (now64(3) - toIntervalDay(3))) AS dead, sum(event_count) AS event_coun` |
| 4 | 127 | 59 | 61 | 1207 | 3 | `SELECT toStartOfHour(receivedAt) AS bucket, toUInt32(uniqExact(eventId)) AS count FROM default.benemetrics_issue_events FINAL WHERE (appId = '01a2a32b-239e-73c3` |
| 4 | 126 | 57 | 57 | 83 | 3 | `SELECT * FROM (SELECT fingerprint, uniqCombined64Merge(events) AS event_count, uniqCombined64Merge(users) AS user_count, min(firstSeen) AS first_seen, max(recei` |
| 1 | 73 | 73 | 73 | 75 | 3 | `SELECT * FROM (SELECT fingerprint, uniqCombined64Merge(events) AS event_count, uniqCombined64Merge(users) AS user_count, min(firstSeen) AS first_seen, max(recei` |

## 8. ClickHouse background work of the stack under test

| table | new parts | avg rows per part | merges | merge time s | rows rewritten by merges | rows kept | rewrite factor |
|---|---|---|---|---|---|---|---|
| benemetrics_metrics | 1961 | 15 | 703 | 56.6 | 10318045 | 29109 | 354× |
| benemetrics_events | 1401 | 7 | 311 | 29.4 | 302535 | 10219 | 30× |
| benemetrics_issue_stats | 1126 | 2 | 219 | 1.6 | 19463 | 86 | 226× |
| benemetrics_issue_events | 1126 | 2 | 218 | 3.1 | 258120 | 2586 | 100× |

## Automatic findings

- route `GET /api/apps/:appId/metrics/stats`: p95 418 ms over 51 requests (clickhouse 99%)
- route `GET /api/apps/:appId/releases`: p95 763 ms over 4 requests (clickhouse 99%, postgresql 0%)
- route `GET /api/projects/:projectId/duplication`: p95 1423 ms over 4 requests (postgresql 69%)
- clickhouse operation p95 417 ms (51 calls): `SELECT count() AS count, avg(value) AS mean, quantile(0.5)(value) AS p50, quantile(0.75)(value) AS p`
- clickhouse operation p95 761 ms (4 calls): `WITH listed AS MATERIALIZED ( SELECT release, min(first_seen) AS first_seen, max(last_seen) AS last_`
- postgresql operation p95 983 ms (4 calls): `select (select count(*) from "active_apps" where "active_apps"."project_id" = $n), (select count(*) `
- clickhouse operation p95 591 ms (3 calls): `SELECT sumIf(value, metric = 'session_total') + uniqExactIf((dimension, eventId), metric = 'session_`
- clickhouse operation p95 140 ms (6 calls): `SELECT stats.appId AS appId, stats.release AS release, sessions.session_count AS session_count, sess`
- the host disk stalled every task for over 0.5 s in 97 of 109 sample windows: fsync-bound components (NATS JetStream, Postgres, ClickHouse) and ingest acks stall with it
- clickhouse was CPU-throttled in 28% of periods by its container limit
- ClickHouse `benemetrics_metrics`: 1961 parts of 15 rows on average, then 703 merges that rewrote 10318045 rows to keep 29109 (354×)
- ClickHouse `benemetrics_events`: 1401 parts of 7 rows on average, then 311 merges that rewrote 302535 rows to keep 10219 (30×)
- ClickHouse `benemetrics_issue_stats`: 1126 parts of 2 rows on average, then 219 merges that rewrote 19463 rows to keep 86 (226×)
- ClickHouse `benemetrics_issue_events`: 1126 parts of 2 rows on average, then 218 merges that rewrote 258120 rows to keep 2586 (100×)