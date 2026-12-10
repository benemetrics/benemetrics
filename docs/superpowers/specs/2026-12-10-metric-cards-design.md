# Editable metric cards on the Performance tab

## Intent

The Performance tab shows three fixed cards: LCP, INP and CLS. Those are
browser metrics, so the cards only mean something for frontend apps. Mobile,
backend and service apps send other metrics, and service apps send whatever
names their Prometheus endpoint exposes. Every platform should be able to see
its own metrics at a glance.

Each app gets its own editable set of cards. A platform starts with sensible
defaults (browser: LCP, INP, CLS; mobile: app start, frames; backend:
latency, failures, throughput). Service apps start empty, because their
metric names cannot be known in advance.

## Goals

- Every platform's Performance tab shows cards that fit what the app sends.
- Anyone with write access to the app adds, edits, reorders and removes its
  cards; everyone who can read the app sees them.
- A card can summarise a timing (percentile), a ratio, a gauge (latest
  value), an event count (per minute) or a Prometheus counter (increase per
  minute).
- A service app with only scraped metrics gets a working Performance tab.

## Non-goals

- Charts per card. Cards are single numbers; the latency chart stays for
  transactions.
- Choosing the time window. Cards cover the last 24 hours, like the rest of
  the tab.
- Per-user layouts. Cards belong to the app and everyone sees the same ones.
- Alerts from cards. Alert rules stay as they are.
- Colours. Cards show plain numbers with no good/poor thresholds, the browser
  vitals included (today they are coloured). Thresholds, and alerting from
  them, may come later.

## Anti-goals

- A page that costs ClickHouse one query per card per live refresh.
- Editing a card silently changing another app's cards.
- An app whose cards come back after someone removed them all.

## Approaches considered

| Approach            | Card settings                                               | Card values                                | Verdict                                                                           |
| ------------------- | ----------------------------------------------------------- | ------------------------------------------ | --------------------------------------------------------------------------------- |
| A. List on the app  | one JSON column on `apps`, saved whole                      | one ClickHouse query for all cards         | simplest; not chosen                                                              |
| **B. Row per card** | **`metric_cards` table, one row per card, per-card routes** | **one ClickHouse query for all cards**     | **chosen**                                                                        |
| C. Settings only    | JSON column on `apps`                                       | the existing breakdown read, once per card | rejected: one query per card per refresh, and no latest value or counter increase |

Chosen: **B**, by the user's call. Each card is its own row with its own
add, edit and remove routes. Values are still read in one ClickHouse query.

## Design

### Storage: `metric_cards` (Postgres)

| Column       | Type             | Notes                                                                                                             |
| ------------ | ---------------- | ----------------------------------------------------------------------------------------------------------------- |
| `id`         | uuid, `uuidv7()` | primary key                                                                                                       |
| `app_id`     | uuid             | references `apps`, `on delete cascade`; indexed                                                                   |
| `position`   | double precision | the card's order; ties ordered by `id`                                                                            |
| `label`      | text             | 1–200 characters, trimmed (`displayName`)                                                                         |
| `metric`     | text             | the metric name, e.g. `lcp`, `queue_depth`                                                                        |
| `dimension`  | text, nullable   | only this dimension (a transaction name, a release, or a scraped label set like `queue="emails"`); null means all |
| `summary`    | text             | `p50`, `p75`, `p95`, `p99`, `mean`, `latest`, `per_minute`, `increase_per_minute` (check constraint)              |
| `format`     | text             | `duration`, `percent` or `number` (check constraint)                                                              |
| `suffix`     | text             | shown after a `number`, e.g. `°C`, `req`; empty by default                                                        |
| `updated_at` | timestamp        | like the other tables                                                                                             |

Columns go in `db/schema/metric-cards.ts`. The migration comes from
`bunx drizzle-kit generate`.

### Defaults

Defaults live in `shared/metric-cards.ts`, one list per platform:

| Platform | Cards (label: metric, summary, format)                                                                                                                                                  |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| frontend | LCP: `lcp` p75 duration · INP: `inp` p75 duration · CLS: `cls` p75 number                                                                                                               |
| mobile   | Cold start: `app_start_cold` p75 duration · Warm start: `app_start_warm` p75 duration · Slow frames: `frames_slow_rate` mean percent · Frozen frames: `frames_frozen_rate` mean percent |
| backend  | p95 latency: `duration` p95 duration · Failure rate: `failure_rate` mean percent · Requests/min: `duration` per_minute number                                                           |
| service  | none                                                                                                                                                                                    |

**Defaults are real rows from the start** (user's call). Creating an app
inserts its platform's default cards in the same statement that creates the
app. "Reset to defaults" deletes the app's cards and inserts the defaults
again, in one statement. So removing every card really leaves none, and every
card has a real id to edit or remove. Changing a default in
`shared/metric-cards.ts` later reaches only new apps and apps that reset.
There is no backfill: the project is not in production, and an existing
app gets its defaults by resetting.

### API

All under `/api/apps/:appId`. Writes need write access to the app, which the
existing app guard already enforces for mutations. Every route is one
database statement.

| Route                          | Does                                                                                                                                                                                            |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /metric-cards`            | The app's cards ordered by `position, id`. Not paged: an app holds at most 12.                                                                                                                  |
| `POST /metric-cards`           | Adds a card at the end (`position` = current max + 1, computed in the insert). Refused with 409 when the app already has 12; the count check is part of the insert statement. Returns the card. |
| `PATCH /metric-cards/:cardId`  | Changes any of the card's fields, including `position`. Scoped by `app_id` and `id`; no row returned is a 404. Returns the card.                                                                |
| `DELETE /metric-cards/:cardId` | Removes the card. Already gone is a 200.                                                                                                                                                        |
| `POST /metric-cards/reset`     | Replaces the app's cards with its platform's defaults, in one statement.                                                                                                                        |

Bodies are validated with ArkType and reject undeclared keys.

The existing `POST /api/projects/:projectId/apps` changes too: its insert
becomes one statement that creates the app and its platform's default cards
(a CTE on the app insert).

**Reordering** is a `PATCH` of one card's `position`. The browser picks the
midpoint between the new neighbours (or one past the end), so a move writes
one row and never renumbers the others.

### Reading the values: `GET /metrics/summary`

A new read next to `series` and `breakdown`:
`GET /api/apps/:appId/metrics/summary?metric=a&metric=b&from&to`.

- Up to 12 metrics per read, each optionally restricted to one dimension.
  The query string pairs them: `card=<metric>` or
  `card=<metric>|<dimension>`; the exact encoding is the builder's call.
- One ClickHouse query over `benemetrics_metrics FINAL`. It returns one row
  per requested (metric, dimension) with every summary: `count`, `mean`,
  `p50`, `p75`, `p95`, `p99`, `latest` and `increase`.
  - `latest`: the sum of the values at the most recent `receivedAt` in the
    window. For one scraped series, that is its last value; for several
    label sets of a gauge, their total at the last scrape.
  - `increase`: per series (dimension), the sum of the positive steps
    between consecutive samples, where a drop counts the new value as the
    step (a counter reset). The sum is then taken across series. Done with
    a window function in the same query.
- A (metric, dimension) without samples has no row; the card shows "—".
- The browser turns `count` and `increase` into per-minute values (÷ 1440 for
  24 hours), picks each card's field, and formats it.

The frontend's three LCP, INP and CLS breakdown requests go away: those cards
read through this route like any other.

### The Performance tab

```
Performance                                      [Edit cards]
┌─────────────┐ ┌─────────────┐ ┌─────────────┐
│ Queue depth │ │ Req/min     │ │ p95 latency │
│ 42          │ │ 1.2k        │ │ 380 ms      │
└─────────────┘ └─────────────┘ └─────────────┘
(transaction table + latency chart, only when there are transactions)
```

- The cards row always shows. The transaction table and chart show only when
  the app has transactions. The "No transaction metrics" screen goes away.
- An app with no cards: writers see "Add a card", readers see "No cards yet".
- **Edit cards** (writers only) puts the row in edit mode: each card gets edit,
  move left, move right and remove; an add tile sits at the end, and
  **Reset to defaults** asks for confirmation first.
- The card form has these fields: label, metric (offering the app's
  `/measurements` names, free text allowed), dimension (optional), summary,
  format and suffix.
- Formatting happens in the browser. `duration` takes milliseconds and shows
  `ms` under one second, `s` with two decimals above it. `percent` takes a
  0–1 ratio. `number` is compact (`1.2k`), followed by the suffix.

### Live refresh

The cards refresh with the rest of the tab on the existing live notification.
The Prometheus scraper also publishes `benemetrics.metrics.<projectId>.<appId>`
after a scrape with samples, so service apps' cards refresh too. Card
settings do not refresh live; an edit refetches them in the editor's own tab.

## Left to the builder

- The query-string encoding of (metric, dimension) pairs for the summary
  read.
- The exact ClickHouse SQL for `latest` and `increase`, within the semantics
  above.
- How the 12-card limit is enforced inside the insert, as long as it is one
  statement.
- Component layout and copy of the editor, matching the existing UI kit
  (`Btn`, `Stat`, dialogs).
- Tests: DAO and route tests for the card routes and the summary read
  (including a counter reset), a frontend unit test for formatting, and an
  update to the Performance UI e2e test.
- Updating `docs/features/performance-metrics.md`.
