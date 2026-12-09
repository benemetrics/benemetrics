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
  it. It copies every app. Keys, setups, flags, channels and data are not copied (see
  [apps.md](apps.md#lifecycle)). A missing source is a 404.
- **Delete:** queues a job and unlinks the project from every grant and
  rule, the admin rule included, so no one reaches it from the 200 on. The
  job then deletes the apps a page at a time, and the project with its
  flags, segments and channels. `purge=true` also queues each app's stored
  data for deletion, as for an app delete. The job retries until it
  succeeds, so an app created while it runs is deleted too.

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

- Access is resolved in two steps (`db/dao/permissions/scope.ts`), the same
  for admins and everyone else. `scopeDAO.sources` reads the caller's
  sources: their enabled grant and the enabled rules of their groups.
  Then the projects come from the two link tables only: `scopeDAO.check`
  probes one project, and `scopeDAO.page` builds a page of `(projectId,
  writable)` as a CTE that `projectDAO.list` and `projectDAO.overviews`
  join. Each source reads at most a page of its own links, newest first, so
  a page costs sources × limit index entries however many projects exist.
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
- `accessFor(user)` caches in the `scopes` tree: the sources under
  `<owner>` (the user id and sorted groups), each project's answer
  (`{ writable }`) under `<owner>:<projectId>`, and each app's answer with
  its project (`{ projectId, writable }`) under `<owner>:app:<appId>`. An
  app never moves project, so its answer depends only on the scopes, and
  every check is two round trips on a hit (the version, then the value). On
  a miss `scopeDAO.app` finds the app's project and checks it in one query.
  A listed page writes the answer of every project on it, so opening one of
  them needs no query. A user has at most 200 sources (`MAX_LIMIT`).
- A project has no app limit and no app counter: the totals are counted
  when read (`apps` is indexed on `(project_id, id)`, which also serves
  the apps page), so an app create or delete is one plain statement.
- `appCount` is exact: an index count, and the cards need it for "+N
  more". `openIssues` stops counting at 1000, shown as "1,000+": past that
  the number changes nothing, and each count reads at most 1000 entries of
  the issues index (which `last_seen` updates keep churning). Both are
  counted when read: a stored counter would add a write to every ingested
  issue and status change.
- The duplicate is one statement: a CTE inserts the project from the source
  row, a second inserts all its apps from it, a third links the admin
  rule, and an empty result is the 404.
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
- The delete is a NATS job (`benemetrics.projects.delete` on the QUEUE
  stream), since a project's apps are unbounded and each needs its cache
  forgotten and, with `purge`, its purge queued. The route publishes
  `{ projectId, purge }` with message id
  `project-delete:<projectId>:<purge>`, so a repeat within the duplicate
  window is dropped. Then it unlinks the project (`projectDAO.unlink`, one
  statement) and forgets the scopes. In that order: a failed publish
  changes nothing, and a failed unlink still leaves the job to delete it.
  Once unlinked, a repeat DELETE is the out-of-scope 200.
- The job (`backend/consumer.ts`) deletes 200 apps per transaction
  (`projectDAO.deleteApps`), queueing their purges before the commit,
  calls `forgetApps` after it and `working()` to extend the ack deadline,
  until none is left; then it deletes the project. Apps do not cascade
  with their project (flags, segments, channels and links do), so an app
  created after the last page fails the project's foreign key instead of
  vanishing unseen with its cached key and purge. The job then naks with a
  5 s delay, and the redelivery deletes that app too. No lock is needed:
  an app delete racing a page skips the row the other deleted (Read
  Committed re-checks it), so each app is returned once. Two overlapping
  pages (a redelivery while the first still runs) can deadlock; Postgres
  aborts one, and its job naks and retries.
- The tests run on PGlite, a single connection, so they cannot interleave
  transactions: they check the results of the deletes, not their locks.
  The app-created-after-the-last-page race is tested by forcing it with a
  spy. The lock interplay was checked by hand on Postgres, with two
  sessions.
- Creating a project or an app forgets nothing: the new links reach every
  cached source, and no cached answer is for a project that did not exist.
  A grant or rule write calls `forget(keys.scopes)`. A project or app
  delete calls `forgetApps`, which forgets the scopes (the app answers live
  there) and each app's cache roots.
