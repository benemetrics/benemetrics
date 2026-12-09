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

| Route                                | Who                   |
| ------------------------------------ | --------------------- |
| `GET /api/projects`                  | Any user: their scope |
| `GET /api/projects/overview`         | Any user: their scope |
| `GET /api/projects/:id`, `/overview` | Readers               |
| `GET /api/projects/:id/overview/apps`| Readers               |
| `PATCH /api/projects/:id`            | Writers               |
| `POST /api/projects/:id/apps`        | Writers               |
| `DELETE /api/projects/:id/apps/:appId` | Writers             |
| `POST /api/projects`                 | Admins                |
| `POST /api/projects/:id/duplicate`   | Admins                |
| `DELETE /api/projects/:id`           | Admins                |
| `GET /api/projects/search`           | Admins                |

An id outside the caller's scope is a 404, a write without write access a
403, and a DELETE outside the scope a 200 with no body.

## Lifecycle

- **Edit:** `PATCH` changes `name` and `description`; an empty body is a 400.
- **Apps:** a project holds any number of apps. Its page lists them a page
  at a time, oldest first, and loads the next page as the list scrolls.
- **Duplicate:** copies the description and the apps' names and platforms.
  The copy is named `<name> (copy)`, with the source name cut to 193
  characters so the result stays within 200; a `name` in the body replaces
  it. The copy is created at once; a queued job then copies every app, a
  page at a time, so its apps appear as the job runs. Keys, setups, flags,
  channels and data are not copied (see [apps.md](apps.md#lifecycle)). A
  missing source is a 404.
- **Delete:** deletes the project at once, with its flags, segments,
  channels and every grant and rule link, the admin rule's included, so no
  one reaches it from the 200 on. Its apps are dead from then on: they take
  no events or source map uploads (once each app's cached key expires,
  within 300 s) and send no alerts, and no app can be added to it. A queued
  job then deletes the apps one at a time, each with its own app delete job
  for its issues.
  `purge=true` also queues the purge of the project's stored data, keyed on
  the project, so a purge asked after a delete without one still runs.

## Overviews

The projects page loads its projects in one request; a project's page
loads the project, its apps and its alert channels in a request each:

- `GET /api/projects/overview`, the projects page: a page of the projects in
  the caller's scope (cursor and limit as for the plain list).
- `GET /api/projects/:id/overview`, a project's page: that project with
  `canWrite`.
- `GET /api/projects/:id/overview/apps`, a page of the project's apps,
  oldest first (cursor and limit as for the plain list).

Each project carries its totals: `appCount` and unresolved issues as
`openIssues` (counted up to 1000, shown as "1,000+"). A project's page adds its number of feature flags and its
events in the last 24 hours as `events24h`; the projects page adds the
names of its first 8 apps (`apps: [{ id, name }]`), and the card counts
the rest, and answers `{ projects, events }`, with `events` holding each
listed project's events in the last 24 hours. The apps page answers
`{ apps, releases }`: each app's `id`, `name`, `platform` and
`openIssues`, and each one's latest release from ClickHouse. The browser
matches `events` and `releases` to their rows by id. When ClickHouse
fails they are empty (or `events24h` is 0) and the rest is still
served.

`GET /api/projects/:id` stays a plain row: the app layout and the flags page
read it on every load for the name and `canWrite`, and need no counts.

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
  writable)` as a CTE that `projectDAO.list` and `projectDAO.overviews`
  join. A grant walks only the grant links and a rule only the rule links.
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
  for `projectDAO.list` and `projectDAO.overviews`. Caching it would store a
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
- The route inserts the copy from the source row and links the admin rule
  in one statement (`projectDAO.duplicate`; no row is the 404), then
  publishes `{ sourceId, projectId }` (`benemetrics.projects.duplicate` on
  the QUEUE stream, message id `project-duplicate:<projectId>`). A failed
  publish answers 500 and leaves the copy without apps, for the admin to
  delete.
- The duplicate job (`backend/consumer.ts`) copies 200 apps per statement
  (`projectDAO.copyApps`), in source id order, until none is left or the
  copy is gone. A copy's id is its source app's id with the first 48 bits,
  the UUIDv7 timestamp, taken from the copy's project id, the time of the
  duplication: fixed for the job, so a redelivery starts over and its
  already copied pages insert nothing (`ON CONFLICT DO NOTHING`). Known
  and accepted: a copied app deleted between a failed run and its
  redelivery is copied again, as nothing records which copies existed. The
  copies sort by their random bits among themselves, not in the source's
  order. The copy's row is read under a key-share lock, as `appDAO.create`
  does, so a delete of the copy waits for the page, and its delete job
  then takes the page's apps too. Two copies collide only if both share a
  millisecond and a source app: the same project duplicated twice in one
  millisecond, or an app created in the millisecond of its project's
  duplication; the colliding app is then not copied.
- The overviews are one Postgres query each: scalar subqueries for the
  counts and the first 8 app names (`projectDAO.overviews` for a page of
  projects, `projectDAO.overview` for one, `appDAO.overviews` for a page
  of apps). Then one ClickHouse query: `projectEvents` counts the listed
  projects' last day, which the `(projectId, receivedAt)` sort key bounds.
  It counts a deleted app's last day too, until it ages out. `appReleases`
  reads only the page's apps, so it waits for the Postgres query, and does
  not read every stored event or session: each release's first event and
  first session come from the `releases` projections on
  `benemetrics_events` and `benemetrics_metrics` (ClickHouse migration
  0014, one row per project, app and release or metric dimension). The
  projections need `deduplicate_merge_projection_mode` set to `rebuild`
  (the tables are ReplacingMergeTree), and `purgeApp` must use `ALTER
  TABLE … DELETE`, not a lightweight `DELETE` (see apps.md). The
  subqueries name their tables with aliases: Drizzle drops table names from
  columns in a single-table select, which makes correlated references
  ambiguous.
- The route deletes the project row and publishes the job,
  `{ projectId, purge }`, in one transaction (`projectDAO.delete`, one
  statement and the publish); then it forgets the scopes. Flags, segments,
  channels and links cascade, and their cascade is bounded (links: one per
  source). A failed publish rolls the delete back and answers 500: nothing
  changed. The publish has no message id: a repeat after a rollback must
  queue its own job, which a duplicate window would drop. A repeat after
  success queues a job that finds no app left.
- The job may run before the transaction commits (the publish comes first).
  Its first step, `projectDAO.exists`, reads the project row under a
  key-share lock, which waits for the uncommitted delete: no row once it
  commits, the row once it rolls back (the publish succeeded but the
  commit failed), and then the job acks and does nothing.
- Apps hold no foreign key to their project, so the row goes at once,
  whatever the number of apps. An app whose project is gone is dead because
  every read of an app goes through its project: the DSN lookup
  (`appDAO.findByPublicKey`) and the upload token lookup
  (`appSdkDAO.findByTokenHash`) join `projects`, the alert rules
  (`alertRuleDAO.listEnabled`) require the project, and access goes through
  the project's links, which cascaded. The cached DSN and upload lookups
  keep answering for up to 300 s: the job forgets each app's keys only as
  it deletes it. `appDAO.create` inserts from the project row under a
  key-share lock: a project delete waits for the insert to commit (and the
  job, which waits for the delete, then takes the app), and an insert after
  the delete finds no project and adds nothing (the route's 404).
- The delete job (`benemetrics.projects.delete` on the QUEUE stream,
  `backend/consumer.ts`) handles what the route cannot bound: the apps,
  each app's cached keys, and their issues. With `purge`, it first queues
  one purge for the whole project (`queueAppPurge(projectId)`, message id
  `project-purge:<projectId>`), which deletes the project's rows and
  replays by project, not by app. Then it takes the apps one at a time,
  since much cascades from each: it queues the app's delete job without
  purge (see [apps.md](apps.md#lifecycle); that job deletes the app's
  issues and source maps), then deletes the app's row (`appDAO.delete`),
  forgets the app's own keys (`appRoots`: the route already retired the
  scopes, and the project's apps are out of everyone's reach, so retiring
  them again per app would empty every user's access cache once per app),
  and calls `working()` to extend the ack deadline, until none is
  left. Queued first, so a crash between the two leaves the app to the
  redelivery, whose repeat publish the duplicate window drops. A failure
  naks with a 5 s delay. No lock is needed: deletes racing on one app
  (the route, this job, the app's job) each re-check the row (Read
  Committed), so the app is returned once.
- The tests run on Postgres with a pool of connections, so concurrent
  requests interleave their transactions as in production.
- Creating a project or an app forgets nothing: the new links reach every
  cached source, and no cached answer is for a project that did not exist.
  A grant or rule write calls `forget(keys.scopes)`. A project delete
  forgets the scopes; an app delete calls `forgetApps`, which forgets the
  scopes (the app answers live there) and each app's cache roots.
