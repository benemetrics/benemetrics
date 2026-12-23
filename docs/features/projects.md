# Projects

A project groups the apps that ship together. It owns its apps, feature
flags, segments and alert channels, and it is the unit access is granted on.
Apps are described in [apps.md](apps.md).

## What a project is

| Field         | Notes                                                        |
| ------------- | ------------------------------------------------------------ |
| `name`        | Free text, trimmed, 1–200 characters.                        |
| `description` | Free text, at most 1000 characters. Defaults to empty.       |
| `updatedAt`   | Set by every write. The id is a uuidv7, so it orders by age. |

## Access

Permission grants and rules link identities and IdP groups to projects, each
link read-only or writable. A user reads a project when any enabled link
reaches it and writes when any of those links can write. Admins (the
`OIDC_ADMIN_GROUP` claim) read and write every project: their group has a
built-in writable rule linked to every project, which the permission
routes neither list nor change.

| Route                                   | Who                   |
| --------------------------------------- | --------------------- |
| `GET /api/projects`                     | Any user: their scope |
| `GET /api/projects/:id`                 | Readers               |
| `GET /api/projects/:id/duplication`     | Readers               |
| `GET /api/projects/:id/apps`            | Readers               |
| `GET /api/projects/:id/events/count`    | Readers               |
| `GET /api/projects/:id/releases`        | Readers               |
| `PATCH /api/projects/:id`               | Writers               |
| `POST /api/projects/:id/apps`           | Writers               |
| `DELETE /api/projects/:id/apps/:appId`  | Writers               |
| `POST /api/projects`                    | Admins                |
| `POST /api/projects/:id/duplicate`      | Admins                |
| `DELETE /api/projects/:id`              | Admins                |
| `GET /api/projects/search`              | Admins                |

An id outside the caller's scope is a 404, a write without write access a
403, and a DELETE outside the scope a 200 with no body.

## Lifecycle

- **Edit:** `PATCH` changes `name` and `description`; an empty body is a 400.
- **Apps:** a project holds any number of apps. Its page lists them a page
  at a time, oldest first, and loads the next page as the list scrolls.
- **Duplicate:** copies the description and the apps' names, platforms and
  metric cards.
  The copy is named `<name> (copy)`, with the source name cut to 193
  characters so the result stays within 200; a `name` in the body replaces
  it. The copy is created at once; a queued job then copies every app, a
  page at a time, so its apps appear as the job runs. Keys, setups, flags,
  channels and data are not copied (see [apps.md](apps.md#lifecycle)). A
  missing source is a 404. While copying, the project page polls the
  duplication route and displays the copied and remaining app counts. The
  route returns 404 when no copy job is running; the page then reloads.
- **A copy is not a snapshot:** it takes the source's apps as the job
  reaches them, so it reflects the source while it is being copied. An app
  added to the source during the copy is copied too (its id comes after
  the job's cursor); one deleted before the job reaches it is not; one
  renamed before the job reaches it is copied with its new name. A
  snapshot would read every app in one transaction, which no page bound
  allows for a project of any size.
- **Delete:** marks the project inactive and removes its grant and rule links
  at once, so it no longer appears in project reads or access checks. Its
  apps are dead from then on: they take
  no events or source map uploads (once each app's cached key expires,
  within 300 s) and send no alerts, and no app can be added to it. A queued
  job then deletes the flags, segments and channels in batches, followed by
  the apps one at a time, each with its own app delete job for its issues.
  The worker deletes the inactive project row after its children are gone;
  foreign keys keep apps, flags, segments and channels tied to it until then.
  `purge=true` also queues the purge of the project's stored data, keyed on
  the project. The purge is asked with the delete: a repeat finds no
  project, so it queues nothing, and a project deleted without a purge
  keeps its data until retention expires it.

## Pages

The pages call plain routes, each serving one resource or collection, and
show an inline loader for each piece while it loads; there is no endpoint
that bundles a page. Separate requests can be served by different read
replicas, and one slow or failed piece (a dash, its error on hover) does
not hold back the rest.

- `GET /api/projects`: a page of the projects in the caller's scope,
  newest first (`cursor`, `limit`), each with `canWrite`.
- `GET /api/projects/:id`: one project, with `canWrite`.
- `GET`/`PUT`/`DELETE /api/projects/:id/tracker-link` and
  `GET /api/projects/:id/tracker-options`: the project's link to a Jira project
  or Linear team (`docs/features/jira.md#the-project-link`). The page shows the
  select to writers when a tracker is connected.
- `GET /api/alert-connections?limit=`: `{ id, name, type }` of each alert
  connection, for the channel form's select. Any signed-in user; never a host
  or a credential.
- `GET /api/projects/:id/apps`: a page of the project's apps, oldest first
  (`cursor`, `limit`), each with its unresolved issues as `openIssues`. A
  `platform` limits the page to apps of that platform (a flag's LLM results ask
  for `ai`).
- `GET /api/projects/:id/events/count?since=`: `{ count }`, the project's
  events received since `since` (ISO 8601), over the last 24 hours at
  most: an older `since` counts from 24 hours ago. The browser picks it:
  the pages show the last 24 hours.
- `GET /api/projects/:id/releases?appIds=`: the latest release of each
  listed app (1 to 200 ids, `appIds` repeated), a row per app with events or sessions, including `appId`, `release`,
  24-hour event trend and active releases' session and crash
  counts. `release` is empty when none carries one.

A project, listed or alone, carries its totals: `appCount`, unresolved
issues as `openIssues` (counted up to 1000, shown as "1,000+") and its
number of feature flags as `flags`. The projects page loads a page of
projects, then each card loads its events and its first 8 apps
(`/apps?limit=8`), and counts the rest from `appCount`. A project's page
loads the project, its events, its alert channels and its apps a page at
a time; each page of apps then loads its releases. A ClickHouse failure is
the route's error status, never an empty answer.

## Search

`GET /api/projects/search?q=` lists every project whose name starts with
`q`, ignoring case, in name order; an empty `q` lists them all. It pages by
the last row: `cursor` (its id) and `cursorName` (its name). The permission
pickers use it, so an admin scrolls through every project or narrows them
from the first letter. With `source` (a rule or grant id) it marks each
project the source links (`linked`): that is how an admin checks whether
one project is linked, however many are.

## Permissions page

The page never loads every rule, grant or link:

- **Groups** (`GET /api/permissions/rules`) come newest first, a page at a
  time. **Users** come from `GET /api/permissions/grants?q=`: grants whose
  identity starts with `q`, ignoring case, in identity order, paged by
  `cursor` (the last id) and `cursorIdentity` (its identity). An empty `q`
  lists them all.
- Each rule or grant row carries `projectCount` and its first 8 linked
  projects named (`projects: [{ id, name }]`), oldest project first. The
  row shows them as chips and "+N more", which opens the picker.
- The picker has two tabs: **All**, the project search with the links
  ticked (add a link, or check one by name), and **Linked (N)**, every
  link from `GET /api/permissions/{rules,grants}/:id/projects`, 50 a page,
  oldest project first, with no name filter. Unticking a link there keeps
  its row, so a misclick can be ticked back.
- Create takes `projectIds` (at most 100). An update takes the change
  instead of the whole list: `addProjectIds` and `removeProjectIds` (at
  most 100 each; a project in both is removed), so a toggle sends one id
  and a rule or grant can link any number of projects. An update returns
  the row without its links; the page then reloads that row alone
  (`GET /api/permissions/{rules,grants}/:id`) and keeps the newer of two
  reloads by `updatedAt`.
- A project's tick and chip, and each switch, are locked until their save
  answers: two quick clicks sent together could reach the server out of
  order and leave the opposite of the last one, such as a link the admin
  removed. Other projects and rows stay free.

## Implementation notes

- Alert channels keep their shared identity, type and connection in
  `alert_channels`. A channel holds no credential: it points at an alert
  connection (`docs/features/alert-connections.md`), whose type it takes, and
  each type stores only its own fields (an email's `from` and `to`, a Slack
  `channel`) in a table of its own. Channel reads return those fields and
  `connectionId`; delivery joins the connection and merges its config and
  opened secrets into the one config the notifier gets. Delivery failures log
  the channel identity without upstream error text, which can contain webhook
  URLs or credentials. Moving a channel to a connection of another type
  removes the old type's fields. Only supported fields are stored. A channel
  without a connection (every channel from before connections) is shown as
  incomplete and fails delivery until a writer picks one.

- The row's first 8 projects and the Linked pages walk the link table's
  `(source, project_id)` index: 8 or 50 entries whatever the number of
  links, which is why they come in project-id order. Name order would
  sort every link on each read. The admin rule has no row and no Linked
  page (404 and empty), like every rule route.
- The grant search reads `permission_grants_search_index` on
  `(lower(identity_id) collate "C", id)`, the same range scan as the
  project search below.
- The search reads the `projects_search_index` btree on `(lower(name)
collate "C", id)`. A trigram index cannot serve a prefix of one or two
  letters; a C-collation btree serves any prefix. The prefix is a range of
  the index (from the greater of the prefix and the cursor, to below the
  prefix followed by the highest code point) rather than a `^@` filter: a
  cached generic plan cannot turn `^@ $1` into index bounds and would filter
  the whole index. A page reads about one index leaf and its rows, whatever
  the prefix or the depth.

- Access is resolved the same way for admins and everyone else
  (`db/dao/permissions/scope.ts`): a caller's sources are their enabled
  grant (by identity) and the enabled rules of their groups (`permission_rules`
  is indexed on `group`), and the projects come from the sources' links. Each
  query finds the sources itself, however many there are, in the statement
  that reads the links: `scopeDAO.check` probes one project, `scopeDAO.app`
  an app's project, and `scopeDAO.page` builds a page of `(projectId,
writable)` as a CTE that `projectDAO.list` joins. A grant walks only the grant links and a rule only the rule links.
  Each source reads at most a page of its own links, newest first, so a page
  costs sources × limit index entries however many projects exist, and a
  check one index probe per source. There is no cap on the sources: a cap
  would drop some silently, and with them projects or write access.
- Admins are data, not a code path: a migration seeds the admin rule
  (`adminRuleId`, named "OIDC administrators") and links it to every
  project; `create` and `duplicate` link each new project in the statement
  that inserts it. The server sets the rule's group from `OIDC_ADMIN_GROUP`
  at startup. The rule routes exclude its id in their `WHERE`, so it can be
  neither listed, edited nor deleted through them.
- The link tables are indexed on `(source, project_id)`, the order the page
  reads. There is deliberately no index on `project_id` alone: with one, the
  planner walks every project newest first and probes each against the
  sources, which reads the whole table for a caller who reaches few or none.
- `accessFor(user)` caches in the `scopes` tree, per user id, the answer of
  each project opened (`{ writable }`) under `<userId>:<projectId>`, and of
  each app with its project (`{ projectId, writable }`) under
  `<userId>:app:<appId>`. The IdP groups are not in the key: a group added
  applies at once (out of reach is never cached), and one removed stops
  granting within the 300s TTL, or at once on any permission change. An app never
  moves project, so its answer depends only on the scopes, and every check
  is two round trips on a hit (the version, then the value) and one query on
  a miss. A list is never cached: `access.scope(page)` only builds the CTE
  for `projectDAO.list`. Caching it would store a
  key per listed project (up to 200 a page), most of them never opened.
- A project has no app limit and no app counter: the totals are counted
  when read (`apps` is indexed on `(project_id, id)`, which also serves
  the apps page), so an app create or delete is one plain statement.
- `appCount` is exact: an index count, and the cards need it for "+N
  more". `openIssues` stops counting at 1000, shown as "1,000+": past that
  the number changes nothing, and each count reads at most 1000 entries of
  the issues index (which `last_seen` updates keep churning). Both are
  counted when read: a stored counter would add a write to every ingested
  issue and status change.
- The route inserts the copy from the source row, links the admin rule and
  queues the `project.duplicate` job `{ sourceId, projectId }` from the
  inserted row, in one statement (`projectDAO.duplicate`; no row is the
  404, with no job) ([jobs.md](jobs.md)). The job commits with the copy or
  not at all: no copy is left without its job.
- The duplicate job (`backend/jobs/handlers.ts`) copies 200 apps per
  statement (`projectDAO.copyApps`), in source id order, until none is
  left or the copy is gone. Each copy gets a new id (`uuidv7()`). The same
  statement moves the job's cursor to the page's last source app, matching
  the job's claim: the page and the cursor commit together, so a rerun
  goes on after the last page copied and never copies an app twice (nor
  one deleted since), and a worker whose claim lapsed copies nothing. Any
  number of copies of one source, at once or not, each get their own apps.
  The copy's row is read only while active, as
  `appDAO.create` does. A delete of the copy that races a page leaves apps
  the delete job's retry takes: its final project delete fails while an active
  app remains.
- The counts are scalar subqueries in the one Postgres query of each route
  (`projectDAO.list` for a page of projects, `projectDAO.findById` for
  one, `appDAO.listByProject` for a page of apps). The subqueries name
  their tables with aliases: Drizzle drops table names from columns in a
  single-table select, which makes correlated references ambiguous.
- The event count (`eventsDAO.countProjectEvents`) is one ClickHouse query
  over the project's range since `since`, which the `(projectId,
  receivedAt)` sort key bounds. The range starts at the later of `since`
  and 24 hours ago, so a count reads at most a day of the project's rows
  (the projects page runs one per card). It is clamped rather than
  refused: the browser's clock may be off. It is a plain `count()`, which
  reads no column beyond the key: a redelivered event counts twice until
  merges drop the duplicate, a rare error the rounded number ("7.2k")
  hides. Deduplicating (`uniq(id)`) would read every id of the range, the
  widest column. For projects of millions of events a day, a per-hour
  count projection (as for the releases) would make the read constant. It
  counts a deleted app's events too, until they age out.
- The releases and app statistics (`eventsDAO.appReleases`) read only the
  listed apps. They include event trends and session counts across active
  releases. ClickHouse migration 0015 provides `releases` projections on
  `benemetrics_events` and `benemetrics_metrics`. The projections need
  `deduplicate_merge_projection_mode` set to `rebuild` (the tables are
  ReplacingMergeTree), and `purgeApp` must use `ALTER TABLE … DELETE`, not
  a lightweight `DELETE` (see apps.md).
- The route marks the project inactive and, from the updated row, queues
  the `project.delete` job `{ projectId }`, and with `purge` the
  `app.purge` job `{ projectId }` due an hour later, in one statement
  (`projectDAO.delete`); then, if a row went, it forgets the scopes.
  Permission links are removed in the same statement. Flags, segments and
  channels retain their project foreign keys and are removed by the job.
  Project lookups, permission scopes and child creation use the regular
  `active_projects` view, which filters inactive rows without a refresh.
  Cleanup jobs and conditional updates use the underlying table. The
  jobs commit with the delete or not at all, and a job is only claimed once committed, so it never runs
  before its delete. A repeat deletes no row, so it queues no job and
  forgets nothing.
- Apps retain their project foreign key. An app whose project is inactive is dead because
  every read of an app goes through its project: the DSN lookup
  (`appDAO.findByPublicKey`) and the upload token lookup
  (`appSdkDAO.findByTokenHash`) join `active_projects`, the alert rules
  (`alertRuleDAO.listEnabled`) and the threshold sweeper's apps
  (`alertRuleDAO.listThresholdApps`) require the project, and access goes through
  the project's links, which cascaded. The cached DSN and upload lookups
  keep answering for up to 300 s: the job forgets each app's keys only as
  it deletes it. `appDAO.create` inserts from the active project row,
  with no lock: an insert after the delete finds no project and adds nothing
  (the route's 404), and one that raced the delete leaves an active app under
  the inactive project, which makes the job's final delete fail on its foreign
  key until the retry deletes the app. The one gap is an insert whose statement
  outlasts the whole delete job.
- Flags, segments and alert channels are created the same way, each in one
  statement that inserts from the active project row.
  A flag's create also checks its segments against the project in that
  statement (a segment deleted meanwhile fails the insert on its foreign key) and
  inserts its segment links and variants from the new row; a segment's
  inserts its rules. A segment outside the project stores nothing and is
  a 400. OFREP's config (`featureFlagDAO.servingConfig`) and the channel
  lookups require the project to be active, and the delete route forgets
  the project's cached config (`flags:<projectId>`), so a deleted project's
  flags stop serving at once, before the job reaches them.
- The delete job (`project.delete`, `backend/jobs/handlers.ts`) deletes up
  to 200 flags, segments or channels per statement, then handles the apps,
  each app's cached keys, and their
  issues. The project's purge, if asked, was queued with the delete, keyed on
  the project, not its apps: it deletes the project's rows and replays by
  project. The job takes the apps one at a time, since much cascades from
  each: one statement (`appDAO.deleteNext`) marks the next app inactive after the
  job's cursor, queues its `app.delete` job (see
  [apps.md](apps.md#lifecycle); that job deletes the app's issues, source maps and then the app row) and moves the cursor to it, matching the job's claim. Then
  the job forgets the app's own keys (`appRoots`: the route already
  retired the scopes, and the project's apps are out of everyone's reach,
  so retiring them again per app would empty every user's access cache
  once per app), until none is left. It removes the inactive project row if
  the app cleanups have finished; otherwise the last app cleanup removes it
  once the other project children are gone. A failure is retried
  ([jobs.md](jobs.md)), and the rerun goes on after the last app deleted;
  a crash between a delete and its `forget` leaves that app's cached keys
  to their 300 s TTL. No lock is needed: deletes racing on one app (the
  route, this job) each re-check the row (Read Committed), so the app is
  returned once.
- The tests run on Postgres with a pool of connections, so concurrent
  requests interleave their transactions as in production.
- Creating a project or an app forgets nothing: the new links reach every
  cached source, and no cached answer is for a project that did not exist.
  A grant or rule write calls `forget(keys.scopes)`. A project delete
  forgets the scopes; an app delete calls `forgetApps`, which forgets the
  scopes (the app answers live there) and each app's cache roots.
