# Performance metrics

Numeric samples (transaction durations, failure rates, web vitals, SDK
measurements, scraped Prometheus series) stored per app in ClickHouse and read
back as time series and breakdowns. The **Performance** tab shows them for the
last 24 hours; threshold alerts read the same store.

## Where samples come from

Every sample is one row: `metric`, `value`, `dimension`, `tags`, plus the
`projectId`, `appId`, `eventId` and `receivedAt` it belongs to.

| Source                       | Metrics                                                               | `dimension`           |
| ---------------------------- | --------------------------------------------------------------------- | --------------------- |
| Any event or transaction     | `event_count` (1 per item)                                            | the transaction name  |
| Error events                 | `error_count`, or `fatal_count` for level `fatal`                     | the transaction name  |
| Transactions with timestamps | `duration` (ms) and `failure_rate` (0 or 1, one per `duration`)       | the transaction name  |
| `measurements` on an item    | one sample per measurement (`lcp`, `inp`, `cls`, `app_start_cold`, …) | the transaction name  |
| `session` / `sessions` items | `session_total`, `session_crashed`, summed per release per envelope   | the release           |
| Prometheus scrape            | one sample per series line                                            | the series' label set |

`backend/domain/metrics-samples.ts` derives the event and session samples at
ingest (`dispatchIngestedEvent`); OTLP spans and v2 span items are converted to
transactions first, so they get the same samples. `failure_rate` counts every
status except `ok`, `cancelled` and `unknown` as a failure, as Sentry does.

The counters derived here (`event_count`, `error_count`, `fatal_count`,
`session_total`, `session_crashed`), plus `duration` and `failure_rate` on
timed transactions, are never taken from an SDK measurement or a scraped series
of the same name: alerts and stats count their rows, and a same-named sample
would inflate them.

### Prometheus scraping

A service app with a scrape config (see [Apps](apps.md)) is pulled by the
backend's cron (`METRICS_SCRAPER_CRON`, every minute by default) when due. The
text exposition format is parsed line by line from the stream: comments,
`_bucket` series, non-finite values and names outside the configured prefixes
are skipped, a line over 64 KiB aborts the scrape, and at most 1000 samples are
kept per scrape. A scrape's samples share one `eventId` and `receivedAt`.

Each sample's `dimension` is its label set, sorted by label name
(`code="500",route="/pay"`). The store collapses rows that share a sort key,
so without it every series of a metric would collapse into a single row per
scrape.

## Storage

Samples go through NATS (`benemetrics.metrics`, batched every 100 ms) into the
ClickHouse NATS engine table `nats_metrics`, and a materialized view moves them
into `benemetrics_metrics`:

- `ReplacingMergeTree`, sorted by
  `(projectId, appId, metric, receivedAt, eventId, dimension)`. A redelivered
  NATS message produces identical rows, and the sort key collapses them. Reads
  that count or aggregate use `FINAL` so duplicates not yet merged are not
  counted. Reads whose answer duplicates cannot change (distinct names) skip
  it.
- Two samples are kept apart only by that key: two samples from one event
  with the same metric and dimension are one row. That is why sessions are
  summed per release before they are written, and why scraped series carry
  their label set as the dimension.
- The events TTL (settings → retention) applies to the metrics store too.

Samples are bucketed by `receivedAt` (when the backend received them), not by
the SDK's own timestamps.

## Reads

All under `/api/apps/:appId`, scoped to that app (404 outside the caller's
projects). Each is one ClickHouse query.

### `GET /metrics/series`

Bucketed points for one metric: `count`, `mean`, `p50`, `p95`, `p99` per
bucket.

| Query         | Notes                                                                                                                                            |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `metric`      | Required.                                                                                                                                        |
| `dimension`   | Only that dimension.                                                                                                                             |
| `from`, `to`  | ISO timestamps. Default: the 6 hours up to now. `from` after `to` is a 400.                                                                      |
| `stepSeconds` | 1 to 86400. Default by window: ≤ 6 h → 60, ≤ 48 h → 300, longer → 3600.                                                                          |
| `top`         | 1 to 100. Splits the series per dimension for the `top` dimensions, ranked as `breakdown` ranks them. Without it every point has dimension `""`. |

The series is not paginated. Its bucket count (window ÷ step × `top`) is
capped at 10 000 instead, which also bounds ClickHouse's memory; a larger read
is a 400. Buckets are aligned to the epoch, not to `from`, so the first and
last bucket can be partial. The response also carries the metric's `unit`
(`millisecond`, `ratio`, `count`, or `none` for unknown names).

### `GET /metrics/breakdown`

One row per dimension: `count`, `mean`, `p50`, `p75`, `p95`, `p99`, ordered by
count (then name), at most `limit` rows (1–100, default 10). `total=true`
folds every dimension into one row; with no samples there is no row (not a row
of `NaN`s). Same `metric`, `dimension`, `from` and `to` as the series.

### `GET /measurements`

The distinct metric names of the app, cursor-paged by name, without the
derived counters and `failure_rate`. The alert-rule form offers them for
latency alerts.

Quantiles are ClickHouse's `quantile` (sampled, approximate), not exact.

## The Performance tab

`useAppPerformance` (frontend) reads the last 24 hours in parallel:

- `duration` and `failure_rate` breakdowns (100 rows each) for the transaction
  table: throughput (samples per minute), p50, p95 and failure rate. Both have
  one sample per timed transaction, so they rank the same transactions.
- an hourly `duration` series for the top 100 transactions, for the selected
  row's latency chart. A failed series read leaves the charts empty instead of
  failing the page.
- `lcp`, `inp` and `cls` breakdowns with `total=true`; the tiles show p75,
  colored by the web-vitals thresholds.

All derivation (hour slots, rounding, throughput, failure percentage) is done
in the browser.

### Live refresh

When an ingest yields a sample the page shows (anything but the derived
counters), the backend publishes `benemetrics.metrics.<projectId>.<appId>` on
core NATS. The page subscribes over the live-feed connection (the auth callout
allows `benemetrics.metrics.<projectId>.*` for the user's projects) and
refetches, throttled to once per 2 seconds. A refetch keeps the current
numbers on screen until it lands. Scraped series do not publish: the page does
not show them.

## Alerts

Threshold rules read the same store every minute per app:
`event_count`, `error_count` and `fatal_count` count rows over the window, and
`latency` takes a percentile of a chosen measurement (default `duration`). No
samples is `null`, not 0, so a "below N" rule never fires on silence.
