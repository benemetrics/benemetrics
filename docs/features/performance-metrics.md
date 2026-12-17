# Performance metrics

Numeric samples (transaction durations, failure rates, web vitals, SDK
measurements, scraped Prometheus series) stored per app in ClickHouse and read
back as time series, breakdowns and stats. The **Performance** tab shows
each app's own editable metric cards and its transactions for the last 24
hours; threshold alerts read the same store.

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
| Prometheus scrape or push    | one sample per series line                                            | the series' label set |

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
kept per scrape. A scrape's samples share one `eventId` and `receivedAt`. A
scrape that fails (a refused address, a timeout, a non-2xx status, an aborted
body) is logged as `[metrics] scrape failed for <appId>: <reason>`, without the
URL, which may carry a token; the app is tried again at its next due time.

### Prometheus push

A service app can also push: `POST /api/:id/metrics` takes the same text
exposition format as the body (the app's key authenticates it like the other
ingest routes, `sentry_key` or the headers). It goes through the same parser as
a scrape, so the same lines are skipped, the app's scrape prefixes apply when
it has a scrape config (push works without one). More than 1000 samples in a
request is a 413 (a scrape keeps the first 1000). The body is capped like other ingest bodies (1 MiB). A
request's samples share one `eventId` and `receivedAt`, as a scrape's do. A
non-service app, or a body with no usable sample, is a 400. The Metrics setup
tab shows the URL and a `curl` example.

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
count (then name), at most `limit` rows (1–100, default 10). With no samples
there are no rows. Same `metric`, `dimension`, `from` and `to` as the series.

### `GET /metrics/stats`

One metric's numbers over the window: `count`, `mean`, `p50`–`p99`, `latest`
and `increase`, as `{ data }`; `data` is `null` when there are no samples.
`metric` is required (at most 200 characters). With no `dimension` it covers
every dimension of the metric; with one, only that dimension. `from` and `to`
are as in the series, except that the window is at most 7 days (a longer one is
a 400): the read scans every sample of the window. Elysia splits a query value
on commas, so the route joins the pieces of a `dimension` back: a Prometheus
label set such as `code="500",route="/pay"` arrives whole.

`latest` sums the values at the last `receivedAt` (one scrape of every
series). `increase` sums, per series (dimension), the rises between
consecutive samples; a drop is a counter reset and counts the new value.

### `GET /measurements`

The distinct metric names of the app, cursor-paged by name, without the
derived counters and `failure_rate`. The alert-rule form offers them for
latency alerts, and the metric-card form for cards.

Quantiles are ClickHouse's `quantile` (sampled, approximate), not exact.

## The Performance tab

The tab shows the app's **metric cards** on top and, when the app has
transactions, the transaction table and latency chart below. Everything
covers the last 24 hours, and all derivation (picking a card's value,
formatting, hour slots, throughput, failure percentage) happens in the
browser.

### Metric cards

Each card is one number: a metric, optionally one dimension of it (a
transaction, a release, or a scraped label set like `queue="emails"`), how to
summarise it, and how to show it. Cards are rows of `metric_cards` (Postgres),
one per card, ordered by `position` (ties by id); an app holds at most 12.

| Summary               | Value                                                                                         |
| --------------------- | --------------------------------------------------------------------------------------------- |
| `p50` … `p99`, `mean` | over every sample in the window                                                               |
| `latest`              | the sum of the values at the last `receivedAt`: a gauge's last scrape, summed over its series |
| `per_minute`          | samples per minute (throughput for `duration`, events for `event_count`)                      |
| `increase_per_minute` | a Prometheus counter's increase per minute; a drop is a counter reset                         |

Formats: `duration` (milliseconds, shown as `ms` below a second, `s` above),
`percent` (a 0–1 ratio), `number` (compact, 3 significant digits, with an
optional suffix). There are no colours or thresholds.

**Defaults.** Creating an app inserts its platform's default cards in the same
statement; "Reset to defaults" deletes the app's cards and inserts the
defaults again, in one statement. The defaults live in
`shared/metric-cards.ts`, so changing one reaches only new apps and apps that
reset.

| Platform | Default cards                                                      |
| -------- | ------------------------------------------------------------------ |
| frontend | LCP (`lcp` p75), INP (`inp` p75), CLS (`cls` p75)                  |
| mobile   | Cold start, Warm start (p75), Slow frames, Frozen frames (average) |
| backend  | p95 latency, Failure rate (`failure_rate` average), Requests/min   |
| service  | none: a service's metric names are its own                         |

**Editing.** Anyone with write access to the app adds, edits, moves and
removes cards (`POST`, `PATCH`, `DELETE /api/apps/:appId/metric-cards[/:id]`,
`POST …/metric-cards/reset`); everyone who can read the app sees them
(`GET …/metric-cards`). A 13th card is a 409. A move is a `PATCH` of one
card's `position` to the midpoint of its new neighbours, so it rewrites only
that card. The card form offers the app's measurement names.

**Values.** Each card reads its own value: one `GET /metrics/stats` with the
card's `metric` and `dimension` (the page sends them, so the backend never
looks the card up). Every card has its own loader and its own Retry, so a slow
or failing card holds back neither the others nor the transaction table and the
chart. A card without samples shows `—`.

**Copies.** A duplicated project's apps get copies of their source app's
cards (same labels, metrics, positions), made in the statement that copies the
app. A source app with no cards copies none, not the defaults.

### Transactions

- `duration` and `failure_rate` breakdowns (100 rows each) for the transaction
  table: throughput (samples per minute), p50, p95 and failure rate. Both have
  one sample per timed transaction, so they rank the same transactions.
- an hourly `duration` series for the top 100 transactions, for the selected
  row's latency chart. A failed series read shows its error in the chart
  panel instead of failing the page.

### Live refresh

The page reads the app's live events stream (`GET /api/apps/:appId/events/live`)
and, on each line, refetches every card, the transactions and the series,
throttled to once per 2 seconds. A refetch keeps the current numbers on screen
until it lands. A scrape writes no event, so the page also refetches the same
three every minute (the default scrape interval): a card on scraped metrics is
at most about a minute behind.

## Alerts

Threshold rules read the same store every minute per app:
`event_count`, `error_count` and `fatal_count` count rows over the window, and
`latency` takes a percentile of a chosen measurement (default `duration`). No
samples is `null`, not 0, so a "below N" rule never fires on silence.
