# Releases

A release is a version string an SDK attaches to what it sends (`release` on
an event or transaction, `attrs.release` on a session). There is no release
table and nothing to create: a version appears on the **Releases** tab once
the app has sent an event or a session carrying it, and leaves it when
retention has expired all of them. Service apps have no Releases tab. An AI app's Releases tab compares the
releases of its model calls instead, and none of what follows applies to it
([LLM observability](llm-observability.md#the-pages)). An
accepted envelope with multiple event or transaction items stores each as its
own event so each item's release is retained; non-event items stay with the
first event.

Event storage includes the app in its replacement key, so identical event IDs
received at the same millisecond in different apps remain separate. The
upgrade copies retained events before switching tables; events already merged
away under the previous key cannot be recovered. During that upgrade, pause
retention changes and app or project purge jobs: they can otherwise modify
the old table while it is being copied. Incoming events remain queued while
the ClickHouse ingestion source is detached.

A version is kept only when it is a string of 1–200 characters with no `"`
and no control characters (`validRelease`); anything else counts as no
release. The `"` rule is what lets the page link to the issues list with the
query `release:"<version>"`.

## What the page shows

`GET /api/apps/:id/releases` returns `{ data, nextCursor }`: releases first
seen most recently, ordered by first-seen time and then version, newest first.
`limit` defaults to 20 and is at most 100; pass `nextCursor` as `cursor` to
read the next page. There is no limit on how many releases an app can have.
The page loads more on demand. A late event or retention can change a release's
first-seen time between requests, so pagination is not a snapshot. Per release:

| Field                  | Where it comes from                                                                         |
| ---------------------- | ------------------------------------------------------------------------------------------- |
| `firstSeen`/`lastSeen` | Earliest and latest event or session sample with that version.                      |
| `eventCount`           | Distinct events with that version (any type: errors, transactions…). Approximate, see below. |
| `trend`                | Events per hour over the last 24 hours; the frontend fills empty hours with 0.              |
| `issueCount`           | Issues with an event in that release that still exist in Postgres.                          |
| `newIssueCount`        | Of those, issues whose first release is this one, unless they also regressed in it.         |
| `regressedIssueCount`  | Of those, issues that regressed in this release (below).                                    |
| `unresolvedIssueCount` | Of those, issues whose status is `unresolved` now.                                          |
| `fatalCount`           | Of those, issues with a `fatal` event in this release.                                      |
| `environments`         | Distinct non-empty `environment` values the SDK sent on the release's issue events, sorted. |
| `userCount`            | Distinct users on the release's issue events, shown as "affected users": not all users.      |
| `replayCount`          | Distinct replays linked from the release's issue events.                                    |
| `sessionCount`         | Distinct started session IDs, plus pre-aggregated server-mode session totals.                |
| `crashedSessionCount`  | Distinct crashed session IDs, plus pre-aggregated server-mode crashes. `abnormal` is not a crash. |

The page splits loaded releases into **active** (last seen within 3 days) and
**dead**, and shows crash-free sessions per release that has started sessions. A crash-only release remains visible, but its crash-free percentage is unavailable until a session start is recorded.
`GET /api/apps/:id/releases/totals` independently returns the active and dead
counts and total events across all releases, used for the cards and event
shares even before all pages are loaded. Active
releases carry a pill per environment; a release with only sessions has none,
since sessions record no environment.

`GET /api/apps/:id/releases` runs one ClickHouse statement (the list, joined
to the issue, session and trend aggregates of the listed releases only) and
one Postgres query for the state of the issues it found. The release page CTE
is materialized once per request and holds only first and last seen, so the
event counts, issues, sessions and trend are computed for the listed releases
alone. ClickHouse aggregate projections hold distinct event states and
first/last timestamps per release, plus hourly event states for the trend. A
projection on the issue events keeps each issue's earliest-event release, so the
first release needs no scan of every issue event. They add storage and ingest
work. The results still need aggregation and sorting
before pagination. Materialized CTEs require ClickHouse
26.11.20.21, the version pinned in the bundled deployment configurations.

Event counts (per release, in the totals and in the hourly trend) count an event
ID once even when an SDK retried it, using `uniq`: exact up to 65,536 distinct
IDs per count and within about 1% above that. Exact distinct states
(`uniqExact`) held every ID and cost hundreds of milliseconds per request at
millions of events.

## App crash-free sessions

An app's crash-free figure is the share of sessions without a crash over its
**active** releases: those with an event or a session update in the last 3
days, the same rule the page uses. A dead release's sessions no longer count,
so an old, quiet release cannot hide a new one that crashes; an active
release counts all its retained sessions. Sessions sent without a release
never count.

It shows in three places, all from the same definition:

- Beneath the app's name, on every tab, as a `crash-free` pill. The app
  layout reads it from `GET /api/apps/:id/crash-free`
  (`{ sessionCount, crashedSessionCount }`), only for SDK apps: service apps
  send no sessions. The pill is hidden while the app has no sessions.
- The **Crash-free** card on this page, from the same layout request (no
  request of its own).
- Each app's card on the project overview, from `GET /api/projects/:id/releases?appIds=`,
  which also returns the app's events per hour over the last 24 hours for the
  card's sparkline, for the current page of apps.

`GET /api/apps/:id/crash-free`, `GET /api/apps/:id/releases/totals` and each
app's entry on the project overview are cached in Redis for 300 seconds, per
app. ClickHouse is filled asynchronously from NATS, so nothing can invalidate
them on write: new sessions and events show up within five minutes. A miss
(an app with no data) is not cached.

The browser turns the counts into a percentage and fills the hours without
events with 0. Individual session updates carrying a session ID are deduplicated
by ID within each release, including in the app-wide totals. The project overview
uses the same first-seen and version ordering as the releases page. An update without a session ID remains an aggregate
count because there is no stable identity to deduplicate. Older aggregate
samples also remain as recorded; their individual session IDs were not stored,
so duplicate updates in those samples cannot be corrected retroactively.

## New and regressed issues

An issue's **first release** is the release of its earliest retained event in
ClickHouse (`argMin` over `receivedAt`), for both the releases page and the
issues API. Postgres keeps no first release, so events processed out of order
cannot get it wrong. It follows retention: once the earliest events expire,
the first release becomes that of the earliest event left.

An issue **regresses** when an event received after the issue was resolved
reaches it while it is still resolved. The same statement that reopens it
(clearing `resolvedAt`, as a manual unresolve does) records the event's
release in `issue_regressions`, once per issue and release. Rules:

- The event's `receivedAt` is compared with `resolvedAt`: an event received
  before the resolve but processed after it (consumer backlog, retries) leaves
  the issue resolved. Both times come from app hosts, so a large clock skew
  between them can still misorder the two.
- An ignored issue never regresses.
- An event without a release still reopens the issue and fires the regression
  alert, but records no regression row: there is no release to count it in.
- A regression counts in the release that reopened the issue, not in every
  later release the issue shows up in.
- An issue that is new in a release and regressed in that same release counts
  only as regressed.

Regressions are history: resolving the issue again, ignoring it or marking it
unresolved by hand does not change which releases it regressed in. The rows
go when the issue is deleted (stale issues after retention, or the app).
Regression history starts when `issue_regressions` was added; earlier
regressions are not backfilled.

An issue's `createdAt` is the receive time of the first occurrence Postgres
recorded and never changes, so new-issue alert windows stay stable.
