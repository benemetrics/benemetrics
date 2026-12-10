# Editable Metric Cards Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the Performance tab's fixed LCP/INP/CLS cards with per-app, editable metric cards that every platform can use.

**Architecture:** Cards are rows in a new Postgres table `metric_cards`, seeded with the platform's defaults in the same statement that creates the app, and edited one row at a time through app-scoped routes. A new ClickHouse read, `GET /metrics/summary`, returns every summary for all of an app's cards in one query; the browser picks each card's field and formats it.

**Tech Stack:** Bun, Elysia, ArkType, Drizzle (Postgres), ClickHouse, React + Vite frontend, `bun:test`.

**Spec:** `docs/superpowers/specs/2026-12-10-metric-cards-design.md`

## Global Constraints

- One database statement per route; never read-then-write (scope `WHERE` by `app_id` and `id`, treat no returned row as 404).
- Every non-POST response is idempotent; a delete of a missing card returns 200 with no body. No `{ success: true }` bodies.
- Migrations come from `bunx drizzle-kit generate`; never hand-write one.
- DAO methods write their whole query inline: no helper functions inside `db/dao/**` (plain field objects are fine).
- No constants used once, no one-call wrappers. Formatting and value picking happen in the browser.
- At most **12** cards per app. Cards cover the **last 24 hours** (1440 minutes).
- No colours, no thresholds, no alerting from cards.
- Summaries: `p50`, `p75`, `p95`, `p99`, `mean`, `latest`, `per_minute`, `increase_per_minute`. Formats: `duration`, `percent`, `number`.
- Defaults: frontend `LCP`/`lcp`/p75/duration, `INP`/`inp`/p75/duration, `CLS`/`cls`/p75/number. Mobile `Cold start`/`app_start_cold`/p75/duration, `Warm start`/`app_start_warm`/p75/duration, `Slow frames`/`frames_slow_rate`/mean/percent, `Frozen frames`/`frames_frozen_rate`/mean/percent. Backend `p95 latency`/`duration`/p95/duration, `Failure rate`/`failure_rate`/mean/percent, `Requests/min`/`duration`/per_minute/number. Service: none. All defaults have `dimension: null`, `suffix: ""`.
- Backend tests: `bun test --timeout=30000 <file>` from the repo root. Frontend tests: `bun test frontend/src/test/<file>` from the repo root (running from `frontend/` double-registers Happy DOM).
- Commit after each task with the repo identity: `git -c user.name="Tiago Valerio" -c user.email="tiago@valerio.pw" commit`, message ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. A dimension with quotes, commas or `|` (a scraped label set like `code="500",route="/pay"`) must round-trip through the summary read. Covered in Task 3.
2. A card whose metric has no samples must show `—`, not `0` or `NaN`. Covered in Tasks 3 and 4.
3. A 13th card must be refused with 409, and the 12 cards that exist must stay untouched. Covered in Task 2.
4. Editing or deleting another app's card must not touch it: PATCH returns 404, DELETE returns 200 and the card survives. Covered in Task 2.
5. "Reset to defaults" on a service app must leave no cards; on an edited frontend app it must leave exactly the three defaults. Covered in Task 2.

---

### Task 1: Card storage, platform defaults, seeding on app creation

**Files:**

- Create: `shared/metric-cards.ts`
- Create: `db/schema/metric-cards.ts`
- Modify: `db/schema/index.ts` (export the table)
- Create: `db/migrations/<generated>_metric_cards/` (generated)
- Create: `db/dao/metric-cards/index.ts`
- Modify: `db/dao/apps/index.ts` (`appDAO.create`)
- Create: `backend/routes/authenticated/metric-cards.ts`
- Modify: `backend/routes/authenticated/apps.ts` (`.use(metricCardRoutes)` next to `.use(metricsRoutes)`)
- Modify: `docs/features/apps.md` (creating an app also creates its default cards)
- Test: `backend/tests/76-metric-cards.test.ts`

**Interfaces:**

- Produces, in `shared/metric-cards.ts`:
  - `cardSummaries` (readonly tuple of the 8 summaries), `type CardSummary`
  - `cardFormats` (readonly tuple of the 3 formats), `type CardFormat`
  - `interface MetricCardSpec { label: string; metric: string; dimension: string | null; summary: CardSummary; format: CardFormat; suffix: string }`
  - `interface MetricCard extends MetricCardSpec { id: string; position: number }`
  - `defaultMetricCards: Record<Platform, MetricCardSpec[]>` (values from Global Constraints)
  - `interface MetricSummary { metric: string; dimension: string | null; count: number; mean: number; p50: number; p75: number; p95: number; p99: number; latest: number; increase: number }` (used by Tasks 3–5)
- Produces, in `db/schema/metric-cards.ts`: `metricCards` table and `metricCardPublicFields` (id, position, label, metric, dimension, summary, format, suffix).
- Produces: `metricCardDAO.list(appId: string): Promise<MetricCard[]>`, ordered by `position, id`.
- Produces: `metricCardRoutes = new Elysia<"/metric-cards", AppScoped>({ prefix: "/metric-cards" })` with `GET /` returning `MetricCard[]`.

- [ ] **Step 1: Write the failing test** in `backend/tests/76-metric-cards.test.ts`

```ts
it("seeds each platform's default cards when the app is created", async () => {
  for (const [platform, labels] of [
    ["frontend", ["LCP", "INP", "CLS"]],
    ["mobile", ["Cold start", "Warm start", "Slow frames", "Frozen frames"]],
    ["backend", ["p95 latency", "Failure rate", "Requests/min"]],
    ["service", []],
  ] as const) {
    const app = await startTestApp(platform);
    const cards = await json<MetricCard[]>(
      await admin("GET", `/api/apps/${app.appId}/metric-cards`),
    );
    expect(cards.map((card) => card.label)).toEqual([...labels]);
  }
});
// Also assert the frontend LCP card is
// { metric: "lcp", dimension: null, summary: "p75", format: "duration", suffix: "" }
// and that positions strictly increase.
```

(`admin = makeApiRequest(() => TEST_ORIGIN)`, `json` and `startTestApp` from `./test-helpers`.)

- [ ] **Step 2: Run it and see it fail**

Run: `bun test --timeout=30000 backend/tests/76-metric-cards.test.ts`
Expected: FAIL (`GET /metric-cards` is 404).

- [ ] **Step 3: Add `shared/metric-cards.ts`** with the interfaces above.

- [ ] **Step 4: Add the `metric_cards` table** in `db/schema/metric-cards.ts`, with the columns from the spec's Storage table: `id` uuid `uuidv7()` pk; `app_id` uuid not null, references `apps.id` on delete cascade, indexed; `position` double precision not null; `label`, `metric`, `summary`, `format` text not null; `dimension` text nullable; `suffix` text not null default `''`; `updated_at` via `isoTimestamp` like `apps`. Add check constraints `metric_cards_summary` and `metric_cards_format` listing the allowed values. Export it from `db/schema/index.ts`.

- [ ] **Step 5: Generate the migration**

Run: `bunx drizzle-kit generate --name metric_cards`
Expected: a new folder under `db/migrations/` with `CREATE TABLE "metric_cards"`.

- [ ] **Step 6: Seed defaults in `appDAO.create(data: AppInsert)`**

Same signature and return value (`appPublicFields`). Make it one statement: a CTE inserts the app `RETURNING` its fields, a second CTE inserts `metric_cards` rows selected from `jsonb_to_recordset(<defaultMetricCards[data.platform] as JSON>)` joined to the inserted app (position = ordinal, 1-based, e.g. `WITH ORDINALITY`), and the final `SELECT` returns the app row in the `appPublicFields` shape (`publicKey` without dashes).

- [ ] **Step 7: Add `metricCardDAO.list`, the routes file with `GET /`, and mount it** in `apps.ts`.

- [ ] **Step 8: Run the test and see it pass**

Run: `bun test --timeout=30000 backend/tests/76-metric-cards.test.ts backend/tests/12-projects-apps.test.ts backend/tests/75-apps-input-hardening.test.ts`
Expected: PASS. Then `bun check`: no type errors.

- [ ] **Step 9: Update `docs/features/apps.md`** (one paragraph: creating an app also creates its platform's default metric cards; see performance-metrics.md) **and commit**

```bash
git add shared/metric-cards.ts db/ backend/routes/authenticated/ backend/tests/76-metric-cards.test.ts docs/features/apps.md
git commit -m "feat(metrics): metric cards table, seeded with each platform's defaults"
```

---

### Task 2: Editing routes: add, edit, move, remove, reset

**Files:**

- Modify: `db/dao/metric-cards/index.ts`
- Modify: `backend/routes/authenticated/metric-cards.ts`
- Test: `backend/tests/76-metric-cards.test.ts`

**Interfaces:**

- Consumes: Task 1's `metricCards`, `MetricCardSpec`, `MetricCard`, `defaultMetricCards`.
- Produces (DAO; every method is one statement):
  - `create(appId: string, spec: MetricCardSpec): Promise<MetricCard | undefined>` (`undefined` when the app already has 12)
  - `update(appId: string, id: string, patch: Partial<MetricCardSpec & { position: number }>): Promise<MetricCard | undefined>`
  - `delete(appId: string, id: string): Promise<void>`
  - `reset(appId: string): Promise<MetricCard[]>`
- Produces (routes, under `/api/apps/:appId/metric-cards`):
  - `POST /`, with body `MetricCardSpec`; `dimension` and `suffix` optional. Returns `MetricCard`, or 409 `{ error }` past 12.
  - `PATCH /:cardId`, with any subset of `MetricCardSpec` plus `position: number`. Returns `MetricCard`, or 404.
  - `DELETE /:cardId` returns 200 with no body.
  - `POST /reset` returns `MetricCard[]`.
  - The body schema: `label: displayName`, `metric: "0 < string <= 200"`, `dimension: "string | null"`, `summary`/`format` via `arktype.enumerated(...)`, `suffix: "string <= 20"`, `.onUndeclaredKey("reject")`; params `arktype({ "+": "ignore", appId: "string.uuid", cardId: "string.uuid" })`.

- [ ] **Step 1: Write the failing tests** in `76-metric-cards.test.ts`

```ts
it("adds a card at the end and refuses a 13th", async () => {
  const app = await startTestApp("service");
  const spec = {
    label: "Queue",
    metric: "queue_depth",
    summary: "latest",
    format: "number",
  };
  for (let i = 0; i < 12; i++)
    expect(
      (await admin("POST", `/api/apps/${app.appId}/metric-cards`, spec)).status,
    ).toBe(200);
  const over = await admin("POST", `/api/apps/${app.appId}/metric-cards`, spec);
  expect(over.status).toBe(409);
  const cards = await json<MetricCard[]>(
    await admin("GET", `/api/apps/${app.appId}/metric-cards`),
  );
  expect(cards).toHaveLength(12);
  expect(cards[0]).toMatchObject({ ...spec, dimension: null, suffix: "" });
});

it("edits and moves a card, scoped to its app", async () => {
  // frontend app: PATCH LCP { label: "Paint", position: 10 } -> 200, label "Paint",
  // and GET now lists ["INP", "CLS", "Paint"].
  // PATCH the same card id through another app's URL -> 404, card unchanged.
  // PATCH { summary: "p42" } -> 400; PATCH { color: "red" } -> 400.
});

it("removes a card idempotently, never another app's", async () => {
  // DELETE LCP twice -> 200 both times; GET lists ["INP", "CLS"].
  // DELETE INP through another app's URL -> 200, and INP is still listed.
});

it("resets to the platform defaults", async () => {
  // frontend app: delete all three, add one custom card, POST /reset
  // -> 200, body labels ["LCP", "INP", "CLS"]; GET returns the same.
  // service app with one custom card: POST /reset -> 200 []; GET -> [].
});
```

- [ ] **Step 2: Run them and see them fail**

Run: `bun test --timeout=30000 backend/tests/76-metric-cards.test.ts`
Expected: the four new tests FAIL with 404s.

- [ ] **Step 3: Implement the DAO methods**

- `create`: `INSERT … SELECT $appId, coalesce(max(position), 0) + 1, … FROM metric_cards WHERE app_id = $appId HAVING count(*) < 12 RETURNING metricCardPublicFields`. No row returned means the app is full. Because of read committed, two concurrent adds can reach 13; the spec accepts this soft limit.
- `update`: `UPDATE … SET patch WHERE app_id AND id RETURNING`.
- `delete`: `DELETE … WHERE app_id AND id`.
- `reset`: one statement. A CTE deletes the app's cards; the insert selects from `apps a CROSS JOIN jsonb_to_recordset($all::jsonb -> a.platform) WITH ORDINALITY` where `a.id = $appId` and `$all = JSON.stringify(defaultMetricCards)`. Return the inserted rows ordered by position.

- [ ] **Step 4: Add the four routes**: 409 body `{ error: "An app has at most 12 metric cards" }`; PATCH wraps the DAO call in `assertFound`.

- [ ] **Step 5: Run the tests and see them pass**

Run: `bun test --timeout=30000 backend/tests/76-metric-cards.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 6: Commit**

```bash
git add db/dao/metric-cards backend/routes/authenticated/metric-cards.ts backend/tests/76-metric-cards.test.ts
git commit -m "feat(metrics): add, edit, move, remove and reset metric cards"
```

---

### Task 3: The summary read and live refresh for scraped apps

**Files:**

- Modify: `clickhouse/dao/metrics.ts` (add `summary`)
- Modify: `backend/routes/authenticated/metrics.ts` (add `GET /summary`)
- Modify: `backend/domain/prometheus.ts` (`scrapeTarget` publishes the live notification)
- Test: `backend/tests/47-hop-ch-to-metrics-api.test.ts`

**Interfaces:**

- Consumes: `MetricSummary` from `shared/metric-cards.ts`.
- Produces: `metricsDAO.summary(options: { projectId: string; appId: string; cards: { metric: string; dimension: string | null }[]; from: string; to: string }): Promise<MetricSummary[]>`. There is one row per requested pair that has samples; `dimension` echoes the request (`null` = all dimensions).
- Produces: `GET /api/apps/:appId/metrics/summary?cards=<JSON>&from&to` returning `{ data: MetricSummary[] }`. `cards` is a JSON array (`string.json.parse`) of 1–12 `{ metric: string; dimension?: string | null }`. A missing or invalid value is a 400. The range goes through the existing `resolveRange`.

- [ ] **Step 1: Write the failing test** in `47-hop-ch-to-metrics-api.test.ts`

```ts
it("summarises several metrics in one read", async () => {
  const app = await startTestApp("service");
  const base = Math.floor(Date.now() / 60_000) * 60_000 - 10 * 60_000;
  // Four scrapes, one minute apart (one eventId + receivedAt per scrape):
  //   jobs_total   queue="a": 10, 15, 3, 8   (reset at the third)
  //   jobs_total   queue="b":  1,  4  (first two scrapes only)
  //   queue_depth  code="500",route="/pay": 5 then 2;  queue="b": 7 then 4  (last two scrapes)
  // Insert with metricsDAO.insert, dimension = the label set.
  const cards = [
    { metric: "jobs_total" },
    { metric: "jobs_total", dimension: 'queue="a"' },
    { metric: "queue_depth" },
    { metric: "queue_depth", dimension: 'code="500",route="/pay"' },
    { metric: "lcp" },
  ];
  // GET /metrics/summary?cards=<encodeURIComponent(JSON)>&from=<base - 1m>&to=<now>
  expect(
    rows.find((r) => r.metric === "jobs_total" && r.dimension === null)
      ?.increase,
  ).toBe(16);
  expect(rows.find((r) => r.dimension === 'queue="a"')?.increase).toBe(13);
  expect(
    rows.find((r) => r.metric === "queue_depth" && r.dimension === null),
  ).toMatchObject({ count: 4, mean: 4.5, latest: 6 });
  expect(
    rows.find((r) => r.dimension === 'code="500",route="/pay"')?.latest,
  ).toBe(2);
  expect(rows.some((r) => r.metric === "lcp")).toBe(false);
  // cards=[] -> 400; 13 cards -> 400; cards=not-json -> 400.
});
```

- [ ] **Step 2: Run it and see it fail**

Run: `bun test --timeout=30000 backend/tests/47-hop-ch-to-metrics-api.test.ts`
Expected: FAIL (`/metrics/summary` is 404).

- [ ] **Step 3: Implement `metricsDAO.summary`**

One query over `benemetrics_metrics FINAL`. Each sample is matched to the requested pairs it belongs to, and the result is grouped per pair. The shape the tests pin down:

```sql
SELECT pair.1 AS metric, pair.2 AS dimension, pair.3 AS everyDimension,
       count() AS count, avg(value) AS mean,
       quantile(0.5)(value) AS p50, quantile(0.75)(value) AS p75,
       quantile(0.95)(value) AS p95, quantile(0.99)(value) AS p99,
       sumIf(value, receivedAt = lastAt) AS latest,
       sum(step) AS increase
FROM (
  SELECT pair, value, receivedAt,
         max(receivedAt) OVER (PARTITION BY pair) AS lastAt,
         -- per series: the rise since the previous sample; a drop is a counter
         -- reset, so the new value is the rise; the first sample adds nothing
         if(row_number() OVER w = 1, 0,
            if(value >= lagInFrame(value) OVER w, value - lagInFrame(value) OVER w, value)) AS step
  FROM (SELECT metric, dimension, value, receivedAt FROM … FINAL
        WHERE projectId = … AND appId = … AND metric IN {metrics:Array(String)}
          AND receivedAt BETWEEN … AND …)
  ARRAY JOIN arrayFilter(p -> p.1 = metric AND (p.3 = 1 OR p.2 = dimension),
                         {pairs:Array(Tuple(String, String, UInt8))}) AS pair
  WINDOW w AS (PARTITION BY pair, dimension ORDER BY receivedAt
               ROWS BETWEEN 1 PRECEDING AND CURRENT ROW)
)
GROUP BY pair
```

A request `{ metric, dimension: null }` becomes the tuple `(metric, '', 1)`, and `{ metric, dimension: d }` becomes `(metric, d, 0)`. Map `everyDimension = 1` back to `dimension: null`. If the client library will not bind a tuple array, pass three parallel arrays and `arrayZip` them in the query.

- [ ] **Step 4: Add `GET /summary`** to `metricsRoutes` with the query schema above; return `{ data }`.

- [ ] **Step 5: In `scrapeTarget`**, after `metrics.push(...)`, add `void nats.publish(\`${TOPICS.METRICS}.${target.projectId}.${target.id}\`)`(import`nats`from`../nats`). Update the comment in `ingest.ts`and the "Scraped series do not publish" line in`docs/features/performance-metrics.md`: scrapes publish too, because the cards can show scraped metrics.

- [ ] **Step 6: Run the tests and see them pass**

Run: `bun test --timeout=30000 backend/tests/47-hop-ch-to-metrics-api.test.ts backend/tests/57-metrics-window-edges.test.ts backend/tests/68-misc-unit.test.ts`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add clickhouse/dao/metrics.ts backend/routes/authenticated/metrics.ts backend/domain/prometheus.ts backend/domain/ingest.ts backend/tests/47-hop-ch-to-metrics-api.test.ts docs/features/performance-metrics.md
git commit -m "feat(metrics): one summary read for every card; scrapes wake the page"
```

---

### Task 4: Card values and formatting in the browser

**Files:**

- Create: `frontend/src/lib/metric-cards.ts`
- Test: `frontend/src/test/metric-cards.test.ts`

**Interfaces:**

- Consumes: `MetricCard`, `MetricSummary` from `shared/metric-cards.ts` (the frontend imports `shared/*` as `shared/apps` already is).
- Produces:
  - `findSummary(rows: MetricSummary[], card: Pick<MetricCard, "metric" | "dimension">): MetricSummary | undefined` matches on metric and on `dimension`, with `null` matching `null`.
  - `cardValue(card: Pick<MetricCard, "summary">, summary: MetricSummary | undefined): number | null` returns the matching field. `per_minute` is `count / 1440` and `increase_per_minute` is `increase / 1440`. A missing summary gives `null`.
  - `formatCardValue(card: Pick<MetricCard, "format" | "suffix">, value: number | null): string`
  - `positionBetween(before: number | undefined, after: number | undefined): number`

- [ ] **Step 1: Write the failing tests**

```ts
expect(cardValue({ summary: "per_minute" }, { ...row, count: 2880 })).toBe(2);
expect(
  cardValue({ summary: "increase_per_minute" }, { ...row, increase: 720 }),
).toBe(0.5);
expect(cardValue({ summary: "p75" }, undefined)).toBeNull();
expect(formatCardValue({ format: "duration", suffix: "" }, 380.4)).toBe(
  "380 ms",
);
expect(formatCardValue({ format: "duration", suffix: "" }, 2512)).toBe(
  "2.51 s",
);
expect(formatCardValue({ format: "percent", suffix: "" }, 0.01234)).toBe(
  "1.23%",
);
expect(formatCardValue({ format: "number", suffix: "req" }, 1234)).toBe(
  "1.2K req",
);
expect(formatCardValue({ format: "number", suffix: "" }, 0.05)).toBe("0.05");
expect(formatCardValue({ format: "number", suffix: "°C" }, null)).toBe("—");
expect(positionBetween(undefined, undefined)).toBe(1);
expect(positionBetween(3, undefined)).toBe(4);
expect(positionBetween(undefined, 1)).toBe(0);
expect(positionBetween(1, 2)).toBe(1.5);
expect(findSummary(rows, { metric: "jobs_total", dimension: null })).toBe(
  allRow,
);
expect(
  findSummary(rows, { metric: "jobs_total", dimension: 'queue="a"' }),
).toBe(aRow);
```

- [ ] **Step 2: Run them and see them fail**

Run: `bun test frontend/src/test/metric-cards.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement the four functions.** `number` uses `Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 2 })`; `duration` shows `Math.round(v) ms` below 1000 and `(v / 1000).toFixed(2) s` from 1000; `percent` rounds `v * 100` to 2 decimals. The suffix follows after a space when non-empty.

- [ ] **Step 4: Run them and see them pass**

Run: `bun test frontend/src/test/metric-cards.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/lib/metric-cards.ts frontend/src/test/metric-cards.test.ts
git commit -m "feat(metrics): card value picking and formatting"
```

---

### Task 5: The Performance tab: card row, editor, no fixed vitals

**Files:**

- Create: `frontend/src/hooks/use-metric-cards.ts`
- Create: `frontend/src/components/metric-cards.tsx`
- Modify: `frontend/src/hooks/use-performance.ts` (drop `fetchVitalP75`, `PerformanceVitals` and `vitals`)
- Modify: `frontend/src/routes/projects.$projectId.apps.$appId.performance.tsx`
- Modify: `e2e/54-performance-ui.test.ts`
- Modify: `docs/features/performance-metrics.md`

**Interfaces:**

- Consumes: Task 2's routes, Task 3's `GET /metrics/summary`, Task 4's functions, `useResource`, `ConfirmAction`, `Dialog`, `Btn`, `Stat`, `AppOutlet.canWrite`.
- Produces:
  - `useMetricCards(appId: string): Resource<MetricCard[]>` (GET `/metric-cards`).
  - `useCardSummaries(appId: string, cards: MetricCard[] | null): Resource<MetricSummary[]>`. Its deps are `appId` plus the JSON of the cards' `(metric, dimension)` pairs. It sends no request when `cards` is null or empty, and it queries the last 24 hours.
  - `MetricCardsRow({ appId, cards, summaries, canWrite, onChange }: { appId: string; cards: MetricCard[]; summaries: MetricSummary[]; canWrite: boolean; onChange: () => void })`. `onChange` reloads the cards after any write.
  - `useAppPerformance(appId)` returns only `{ transactions }` data, with no `vitals`.

- [ ] **Step 1: Update the e2e test first**, in `e2e/54-performance-ui.test.ts`

- Replace the empty-state test. A frontend app with no data shows the `LCP`, `INP` and `CLS` card labels, each with `—`, and does not show "No transaction metrics".
- Keep "lists an ingested transaction", but remove its reliance on the old empty state.
- Add a new test. Create a card through `POST /api/apps/:id/metric-cards` (`{ label: "Txn p95", metric: "duration", summary: "p95", format: "duration" }`), reload the page, and expect the `Txn p95` label with a value ending in `ms` or `s`.

- [ ] **Step 2: Run it and see it fail**

Run: `bun test --parallel=1 --timeout=60000 e2e/54-performance-ui.test.ts`
Expected: FAIL (the old page shows the empty state, not the cards).

- [ ] **Step 3: Add `use-metric-cards.ts`** with the two hooks.

- [ ] **Step 4: Add `metric-cards.tsx`.**
  - **Row:** a responsive grid of `Stat` tiles: `label`, then `formatCardValue(card, cardValue(card, findSummary(...)))`, then a hint naming the summary, e.g. "p75 · 24h".
  - **Writers:** they get an **Edit cards** toggle. In edit mode each tile has edit, move left, move right and remove controls. Moving calls `PATCH { position: positionBetween(...) }` with the new neighbours' positions. An add tile sits at the end and is hidden at 12 cards. **Reset to defaults** goes through `ConfirmAction`.
  - **Card form:** a `Dialog` with label; metric (an `<input list>` fed by `useMeasurements(appId)` from `use-alerts.ts`); dimension (optional, empty → null); summary and format `<select>`s; and suffix. A 409 or 400 from the API shows its `error` in the dialog.
  - **No cards:** writers see "Add a card", readers see "No cards yet".

- [ ] **Step 5: Rework the page.**
  - **Cards on top:** `MetricCardsRow` renders first and always shows.
  - **Transactions below:** the table and chart render only when `transactions.length > 0`. Delete the "No transaction metrics" return, the `vital()` colour helper and the three vitals `Stat`s.
  - **Live refresh:** `useLiveMetrics` reloads both `useAppPerformance` and `useCardSummaries`.
  - **Loading and errors:** the loading screen shows only while neither cards nor performance data has arrived. A failure in one keeps the other on screen, with the error inline.

- [ ] **Step 6: Run the checks**

Run: `bun check`, then `(cd frontend && bunx tsc --noEmit -p .)`. The only error allowed is the old one in `projects.$projectId.flags.tsx`. Then run `bun test frontend/src/test/` (the Happy DOM double-registration error is a known existing failure) and `bun test --parallel=1 --timeout=60000 e2e/54-performance-ui.test.ts e2e/78-prometheus-scrape.test.ts`.
Expected: the e2e tests PASS.

- [ ] **Step 7: Update `docs/features/performance-metrics.md`.** Rewrite the Performance tab section around cards: the storage, the defaults table, the routes, the summary read and its `latest`/`increase` semantics, editing permissions and the 12-card limit. Remove the vitals description.

- [ ] **Step 8: Commit**

```bash
git add frontend e2e/54-performance-ui.test.ts docs/features/performance-metrics.md
git commit -m "feat(metrics): editable metric cards on the Performance tab"
```
