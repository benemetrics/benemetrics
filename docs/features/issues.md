# Issues

An error or message event (an `event` item from an SDK, or a failed span, see
[LLM observability](llm-observability.md#sending-data)) becomes one row in
`benemetrics_issue_events` (ClickHouse, ReplacingMergeTree on app, fingerprint,
time and event id). Its fingerprint, title, culprit, level and type are worked
out at intake (`backend/domain/issue-digest.ts`). The status, assignee and
links of an issue live in Postgres.

## The issue list

`benemetrics_issue_stats` (AggregatingMergeTree, filled by a materialized view
on the issue events) holds one row per issue: its event and user counts, first
and last time, and the latest title, culprit, level, type, tags and event id
and the first and last release. The list reads it, so a page costs one row per
issue, not one per event of the app.

The list reads the events themselves, as it always did, when the filter looks
at the events of an issue: a level, an environment, a user, a release or a tag
(and their exclusions). A filter on the type, the text, the dates, the times
seen or the status is answered from the stats.

The stats differ from the events in two ways:

- the event and user counts are distinct counts (`uniqCombined64`): exact for
  small issues and within 1% for very large ones, and an event stored twice, by
  a client's retry or a redelivery, counts once;
- the events of an issue expire together with its stats row, when the row's
  latest event expires; which of the older events are still counted before that
  depends on when ClickHouse merges the rows.

It follows the events retention and is purged with its app or project. The
issue page itself (histogram, timeline, tag breakdown) reads the events by app
and fingerprint, which the sorting key serves. An issue's fingerprint and the
issue an event belongs to never change, so those lookups are cached per app
(`issues:<appId>`, 300 s) and the page's reads cost one database query.
