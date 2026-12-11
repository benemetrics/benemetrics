# Releases

A release is a version string an SDK attaches to what it sends (`release` on
an event or transaction, `attrs.release` on a session). There is no release
table and nothing to create: a version appears on the **Releases** tab once
the app has sent an event or a session carrying it, and leaves it when
retention has expired all of them. Service apps have no Releases tab.

A version is kept only when it is a string of 1–200 characters with no `"`
and no control characters (`validRelease`); anything else counts as no
release. The `"` rule is what lets the page link to the issues list with the
query `release:"<version>"`.

## What the page shows

`GET /api/apps/:id/releases` returns the 100 releases first seen most recently,
newest first. Per release:

| Field                  | Where it comes from                                                                         |
| ---------------------- | ------------------------------------------------------------------------------------------- |
| `firstSeen`/`lastSeen` | Earliest and latest event or `session_total` sample with that version.                      |
| `eventCount`           | Distinct events with that version (any type: errors, transactions…).                        |
| `trend`                | Events per hour over the last 24 hours; the frontend fills empty hours with 0.              |
| `issueCount`           | Issues with an event in that release that still exist in Postgres.                          |
| `newIssueCount`        | Of those, issues whose first release is this one, unless they also regressed in it.         |
| `regressedIssueCount`  | Of those, issues that regressed in this release (below).                                    |
| `unresolvedIssueCount` | Of those, issues whose status is `unresolved` now.                                          |
| `fatalCount`           | Of those, issues with a `fatal` event in this release.                                      |
| `environments`         | Distinct non-empty `environment` values the SDK sent on the release's issue events, sorted. |
| `userCount`            | Distinct users on the release's issue events, shown as "affected users": not all users.      |
| `replayCount`          | Distinct replays linked from the release's issue events.                                    |
| `sessionCount`         | Sessions started (`init`) with that version.                                                |
| `crashedSessionCount`  | Session updates with status `crashed`. `abnormal` is not a crash.                           |

The page splits releases into **active** (last seen within 3 days) and
**dead**, and shows crash-free sessions per release that has sessions. Active
releases carry a pill per environment; a release with only sessions has none,
since sessions record no environment.

`GET /api/apps/:id/releases` runs one ClickHouse statement (the list, joined
to the issue, session and trend aggregates of the listed releases only) and
one Postgres query for the state of the issues it found.

## App crash-free sessions

An app's crash-free figure is the share of sessions without a crash over its
**active** releases: those with an event or a session start in the last 3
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

The browser turns the counts into a percentage and fills the hours without
events with 0.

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
