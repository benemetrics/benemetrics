# Feature flags

Flag tracking waits for its exposure and metric publications. Evaluation keeps
exposure recording best effort, so a broker failure does not stop evaluation.

A feature flag is a value an SDK reads at runtime: `boolean`, `string`,
`number` or `json`. It belongs to one project and is served over
[OFREP](https://openfeature.dev/specification/appendix-c) to any app of that
project. Every active flag is also an experiment: its variant weights are the
split, and the results page measures the arms against each other.

## What a flag is

| Field           | Notes                                                                                                  |
| --------------- | ------------------------------------------------------------------------------------------------------ |
| `key`           | The identity SDKs ask for. Unique per project; no whitespace or `/`. Fixed at creation.                |
| `type`          | Fixed at creation. The default `value` is stored as text and decoded back to the type.                 |
| `value`         | The default: served to everyone outside the audience, in the unweighted remainder, or when not active. |
| `status`        | `draft`, `active`, `paused` or `archived`. Only `active` serves variants. Archived is final.           |
| `variants`      | Keyed arms with a value and a weight (0–100, at most 1 decimal, summing to at most 100).               |
| `segments`      | The audience: the user must match at least one. No segment means nobody gets a variant.                |
| `primaryMetric` | The conversion metric the results compare (default `conversion`).                                      |

Only drafts can be deleted; a served flag is retired by archiving, so SDKs
never get `FLAG_NOT_FOUND` for a flag that was live.

A flag or segment is created in one statement, from the active project row: a project being deleted (inactive) gets none (404). A flag's
segments are checked against the project in that statement, and one outside
it stores nothing (400). A PATCH is one statement too. The client sends the flag's `type` (fixed at
creation, so the page has it): the route checks the value and variants
against it, and the statement applies the patch only if the stored type
matches (400 otherwise). A list of segments or variants replaces the flag's; a flag has at most 200 segments (400 otherwise).
It runs at repeatable read: under read committed, two PATCHes at once could
each miss the links the other inserted and leave the union of both lists;
here the second fails on the changed row and is retried on a fresh snapshot.
A segment PATCH is one statement as well: a rule list replaces the
segment's by position, and a change to the rules or match bumps every linked
flag's `updatedAt` in the same statement. It runs at repeatable read with the
same retry, for the same reason.
A status change is one statement, with "archived is final" in its `WHERE`.
Promote reads the flag and its results first, since results come from
ClickHouse, then merges inside `updateMerged`, which writes only if the flag is unchanged since it read it (`xmin`), else rereads. If the flag changed in
between, it returns 409 and the user can reload the results.

Deleting the project stops its flags serving at once
(the config requires an active project, and the route forgets its cache); its
job then deletes the flags and segments 200 at a time (see
[projects.md](projects.md)).

A **segment** is a reusable audience: rules on the targeting key (`id`) or
context attributes (`user.` / `context.` prefixes optional), matched `all` or
`any`. No rules means everyone. Rule values are text from the UI, so `"42"`
equals `42` and `"true"` equals `true`.

## Serving

The SDK surface is `/ofrep/v1` plus `/api/benemetrics/flags/track`,
authorized by the app's DSN key and served by the ingest API (`ingest.<UI host>`, see [Apps](apps.md#sending-data)).

- **Bucketing** is stateless: a hash of `flagKey:targetingKey` into 1000
  buckets, walked against the weights. The same user gets the same arm for
  the same config; nothing is stored per user. The FNV-1a hash goes through a
  Murmur3 finalizer, because FNV-1a alone mixes its low bits poorly and gave
  correlated splits to flags with similar keys (such as timestamped ones), which
  breaks the independence of experiments. Adding the finalizer moved every user
  to a new bucket once, so a flag running at that time served some users a new
  arm.
- **Config cache**: a project's flags, segments and ETag load into Redis
  (`flags:<projectId>`) on a miss. The load reads them 200 rows at a time
  (`MAX_LIMIT`), by id, in one repeatable-read transaction, so the pages are one
  snapshot and a flag never points at a segment the pages missed: a miss costs
  one query for the project, then a query per page of flags and per page of
  segments, so a project has no flag or segment limit. Every OFREP route serves
  from it, so an SDK request costs two Redis round trips and no Postgres
  query. The whole config still lives in one Redis value, so a very large
  project makes that value large. Each write
  `forget()`s the tree after its commit, segment creation included: no flag
  serves a new segment yet, but dry-run reads its rules from the tree.
- **ETag**: a digest of every flag's id, status and `updatedAt`. Segment
  edits bump the `updatedAt` of the flags that use them. A bulk evaluate with
  a matching `If-None-Match` (or `flagConfigEtag`) gets a 304.
- **Live updates** (`/ofrep/v1/events`, SSE): after a write commits, the
  writer refills the cache and publishes the new ETag on
  `flags.changed.<projectId>`. Each stream forwards it as
  `refetchEvaluation` without touching the database, and only streams of
  that project wake up. Refetching clients hit the warm cache. Each stream
  also pings itself every 20s (`OFREP_PING_INTERVAL_MS`), which keeps
  proxies from closing it and re-checks the DSN key: a deleted app or
  project ends the stream. If its NATS subscription closes or fails, the
  stream closes so the client can reconnect.

## Admin page

The flags page never loads a whole project.

- **Flags** come 50 at a time, newest first by id (creation order, so an
  edit never moves a flag), with search (key and description) and the
  status filter applied in SQL. The cursor is the last row's id.
- **Segments** come 100 at a time, each with its `flagCount`, so the "N
  flags" labels need no flag list. The group editor pages the keys of the
  flags using the selected group 20 at a time
  (`GET /feature-flags/segments/:id/flags`).
- **The selected flag** loads its attached groups with their rules
  (`GET /feature-flags/:id/segments`), so its audience and preview stay
  complete when those groups are outside the loaded group page. Its results
  (`GET /feature-flags/:id/results`) refetch when it changes and every 30s
  while the tab is visible.
- **Sidebar trophies** come from `GET /feature-flags/winners?ids=a&ids=b`, at most
  50 loaded flags per request, refreshed every 30s while the tab is visible.
- **Header counts** come from `GET /feature-flags/counts`.
- **Edits** apply the saved entity in place after the 200, without reloading
  the lists. The page does not subscribe to the SDK's SSE stream; changes
  made elsewhere appear on reload.

## Measurement

Results compare each arm's conversion rate against the baseline (the arm
whose value equals the flag default) with a two-sided z-test at 95%.

- **Participants** are distinct users with an exposure or conversion on the
  arm. Including converters ensures a delayed exposure cannot make conversion
  rates exceed 100%.
- **Conversions** are distinct users tracked on the flag's primary metric.
- **Attribution** is stateless: `track` recomputes the user's current arm
  and logs an exposure with the conversion, so a convert-without-evaluate
  still has a denominator.
- **Promote** sets the winner's value as the default and zeroes every
  weight. The winner must be significant.

Exposures and conversions never block a request: they are batched onto NATS
(`benemetrics.flags.exposures`, `benemetrics.flags.metrics`) and ClickHouse
loads them through NATS engine tables, like metrics. The results lag by a
few seconds, and a ClickHouse outage does not affect serving. The stores
keep one row per user per arm and measurement version, so repeat evaluations
collapse on merge. A flag gets a new measurement version when its default,
variant keys, values, weights or order, audience, or primary metric changes,
or when an attached segment's rules change or it is deleted. Old measurements
remain stored but are not mixed with the new configuration. A description or
variant-name edit, a save with no measurement changes, and a pause or resume
keep the version. Existing measurements stay under the empty version
until the flag's next measurement-affecting edit.

## LLM results

For a project with an AI app, the selected flag also shows how each arm did on
model calls: cost and tokens per trace, error rate, p95 latency and scores,
with the change against the baseline. It reads the app's LLM calls, not the
exposures above, so it needs the app's exporter to send the flag (see
[LLM observability](llm-observability.md#flag-arms)). It is not tested for
significance and does not affect promotion.

## To think about

- **What counts as an exposure.** A bulk evaluate logs an exposure for
  every active flag it returns, because the server cannot see which flags
  the SDK actually reads. A user who never reaches the code behind a flag
  still counts as a participant. Assignment is random, so neither arm is
  favored, but rates are diluted: the measured effect shrinks and
  significance takes longer. The alternatives are logging only single-flag
  evaluations and `track` (accurate, but bulk-mode SDKs would record no
  exposures), or having the SDK report real reads (an OpenFeature hook
  calling a track endpoint; needs SDK work).
