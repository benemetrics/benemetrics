# Query key: metrics and SQL

An app's **query key** lets scripts, notebooks and other tools read that app's
data without a signed-in user, in two ways: the metric routes ([reading
metrics](#reading-metrics)) and `POST /api/query`, which runs one read-only SQL
statement and returns the rows. Admins manage the key on the app's page
(below).

## Query keys

A query key belongs to one app and can read nothing else. It is created and
revoked by administrators, like the source map upload token ([apps](apps.md)).

| Route                                    | Who    | Does                                                                         |
| ---------------------------------------- | ------ | ---------------------------------------------------------------------------- |
| `GET /api/apps/:appId/query-key`         | admins | `{ tokenPrefix, lastUsedAt }`; 404 when the app has no key                   |
| `POST /api/apps/:appId/query-key/rotate` | admins | Creates the key, or replaces it; returns `{ token, tokenPrefix, lastUsedAt }` |
| `DELETE /api/apps/:appId/query-key`      | admins | Revokes it; 200 also when there is none                                      |

The key is `bmq_` followed by 32 hex characters. It is shown once, in the answer
to `rotate`; only its SHA-256 hash and its first 8 characters are stored (table
`app_query_keys`). An app of any platform may have one. A rotation or a
revocation applies at once. The answer for a key is cached for up to 300 s, so
the key of a deleted app or project may still answer until that expires, as the
app's ingest key does ([projects](projects.md)); `lastUsedAt` is current to
within the same 300 s.

On the app's page, admins see a **Query key** panel for every app (any platform),
below the source map token: the key's prefix and when it was last used, **Create
key** when there is none, and rotate and revoke buttons (each asks first). A new
key is shown once, with a copy button, and disappears when dismissed or when
another app is opened. Non-admins never see the panel or request the key.

## Reading metrics

The key, as `Authorization: ApiKey <key>`, is accepted by the same routes the
UI reads, for its own app only (any other app is a 404):

| Route (under `/api/apps/:appId`)         | Gives                                                              |
| ---------------------------------------- | ------------------------------------------------------------------ |
| `GET /metrics/stats?metric=duration`     | `count`, `mean`, `p50`–`p99`, `latest` over the window             |
| `GET /metrics/series?metric=duration`    | Bucketed points of one metric                                      |
| `GET /metrics/breakdown?metric=duration` | One row per dimension (say per transaction)                        |
| `GET /crash-free`                        | `{ sessionCount, crashedSessionCount }` over the app's active releases |
| `GET /releases`, `GET /releases/totals`  | The releases, with their sessions and crashes, and their totals     |
| `GET /measurements`                      | The measurement names (`lcp`, `inp`, …) the app has samples of     |

Their parameters and answers are those of [performance metrics](performance-metrics.md)
and [releases](releases.md). Every other route is a 403 for a key, the project
routes included, and a key never writes.

```
curl "https://benemetrics.example.com/api/apps/$APP_ID/metrics/stats?metric=duration&from=2026-12-16T00:00:00Z" \
  -H "Authorization: ApiKey bmq_0123456789abcdef0123456789abcdef"
```

## Running a query

```
curl -X POST https://benemetrics.example.com/api/query \
  -H "Authorization: ApiKey bmq_0123456789abcdef0123456789abcdef" \
  -H "Content-Type: application/json" \
  -d '{"sql": "SELECT metric, count() AS n FROM benemetrics_metrics GROUP BY metric"}'
```

| Status | When                                                                                                   |
| ------ | ------------------------------------------------------------------------------------------------------ |
| 200    | `{ columns: [{ name, type }], rows, truncated }`                                                       |
| 400    | `sql` missing, empty or over 8192 characters, or ClickHouse rejected the statement: `{ error }` is its message |
| 401    | No `Authorization: ApiKey <key>` header (the scheme is case-insensitive), or an unknown or revoked key |

- **One `SELECT` statement.** The backend runs it as
  `SELECT * FROM (<your SQL>) LIMIT 201`, so anything that is not a single
  `SELECT` (writes, DDL, `SET`, `KILL`, `SHOW`, `DESCRIBE`, `EXPLAIN`, a
  `FORMAT` clause, several statements) is a syntax error (400).
- **At most 200 rows.** `truncated` is `true` when more existed. 64-bit integers
  are JSON numbers, so a value above 2^53 loses precision: cast it to a string
  (`toString(x)`) when exactness matters.
- **Limits.** A query stops after 10 seconds, 100 million rows read, 10 GB read
  or 1 GB of memory, and a result over about 10 MB is refused (400 with
  ClickHouse's message). They are set on the ClickHouse user, and a `SETTINGS`
  clause in the SQL cannot change them or the scope. The reply is complete
  before it is sent, so an error that happens after the first rows is a normal
  400, not a half answer.
- **What it can read.** Only the rows of the key's app, in three tables:
  - `benemetrics_events`: `id`, `projectId`, `appId`, `envelopeHeader` and
    `envelopeItems` (the stored envelope as JSON text, readable with
    `JSONExtract*`), `release`, `level`, `receivedAt`.
  - `benemetrics_metrics`: `projectId`, `appId`, `eventId`, `metric`, `value`,
    `dimension`, `tags` (JSON text), `receivedAt`; see
    [performance metrics](performance-metrics.md) for what the samples are.
  - `benemetrics_issue_events`: `appId`, `projectId`, `eventId`, `messageId`,
    `fingerprint`, `title`, `culprit`, `type`, `level`, `release`, `environment`,
    `user`, `replayId`, `tags` (a map), `receivedAt`.

  The tables are `ReplacingMergeTree`: add `FINAL` to a count or a sum so rows
  not yet merged are not counted twice. Flag exposures have no `appId` and are
  not readable.

## How the scope is enforced

The backend never reads or edits the SQL. It finds the key's `appId` and
`projectId` in the database, and sends them to ClickHouse as the request
settings `SQL_project` and `SQL_app`, together with `readonly=1`. The queries run
as a separate ClickHouse user, `benemetrics_query`, which has `SELECT` on the
three tables and nothing else, and each table has a row policy:

```
projectId = getSetting('SQL_project') AND appId = getSetting('SQL_app') AND getSetting('readonly') = 1
```

ClickHouse applies the policy to every reference to the table (subqueries,
`UNION`, joins, aliases, `FINAL`) and uses it to read only that app's part of
the primary key. With `readonly=1` the SQL cannot change the settings, so
`SETTINGS SQL_app = '...'` is refused. A request that omits `readonly=1` or a
scope setting reads no rows or fails. Every other table is refused to that user,
and so are the `file`, `url`, `remote`, `s3` and database table functions and the
`system` tables that hold queries, users and policies. Server metadata such as
`system.settings`, `system.functions` and `system.columns` is readable; it holds
no app's data.

The backend creates and updates the user, its profile (the limits), the grants
and the policies each time it starts (`clickhouse/migrations/reconcile-query-user.ts`),
so a changed password or limit applies on the next start. Its tests are in
`backend/tests/52-sql-isolation.test.ts`.

## What it does not do

- No user session access, no saved queries, dashboards or exports.
- No project-wide queries: a key reads one app.
- No flag exposures.
- No rate limit beyond ClickHouse's per-query limits.
