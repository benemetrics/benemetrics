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
- **Apps:** a project holds at most 200 apps; creating one more is a 409.
- **Duplicate:** copies the description and the apps' names and platforms.
  The copy is named `<name> (copy)`, with the source name cut to 193
  characters so the result stays within 200; a `name` in the body replaces
  it. It copies at most 200 apps, the oldest. Keys, setups, flags, channels and data are not copied (see
  [apps.md](apps.md#lifecycle)). A missing source is a 404.
- **Delete:** removes the project with its apps, flags, segments, channels
  and the grant and rule links to it. `purge=true` also queues each app's
  stored data for deletion, as for an app delete. An app created while the
  delete runs makes it a 409 with nothing deleted; a retry deletes that app
  too.

## Overviews

Each page loads its projects in one request (a project's page loads its
alert channels on its own):

- `GET /api/projects/overview`, the projects page: a page of the projects in
  the caller's scope (cursor and limit as for the plain list).
- `GET /api/projects/:id/overview`, a project's page: that project with
  `canWrite`.

Each project carries its apps (`id`, `name`, `platform`, unresolved issues
as `openIssues`); a project's page adds its number of feature flags, which
the projects page does not show. Beside them,
`events` holds each app's events in the last 24 hours and its latest
release, from ClickHouse: the list answers `{ projects, events }` with the
stats of every listed app, a project's page adds `events` to the project.
The browser matches the stats to their apps by id and sums them per
project. When ClickHouse fails, `events` is empty and the rest is still
served.

`GET /api/projects/:id` stays a plain row: the app layout and the flags page
read it on every load for the name and `canWrite`, and need no counts.

## Search

`GET /api/projects/search?q=` lists every project whose name starts with
`q`, ignoring case, in name order; an empty `q` lists them all. It pages by
the last row: `cursor` (its id) and `cursorName` (its name). The permission
pickers use it, so an admin scrolls through every project or narrows them
from the first letter. The rule and grant lists return each linked project
named (`projects: [{ id, name }]`), so the page never loads every project to
name them (at most 200 per rule or grant). Create takes `projectIds` (at
most 100). An update takes the change instead of the whole list:
`addProjectIds` and `removeProjectIds` (at most 100 each; a project in
both is removed), so a picker toggle sends one id and a rule or grant can
link any number of projects. An update returns the row without its links.
With `source` (a rule or grant id) the search marks each project it links
(`linked`), so a picker checks every link, including those past the 200
the list names.

## Implementation notes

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
- A project holds at most 200 apps, kept by `projects.app_count`. The app
  create is one statement: a CTE adds 1 to the count where it is below 200,
  and the insert selects from it, so a full project returns no row (the
  409) and two concurrent creates cannot both take the last slot. The app
  delete lowers the count in the statement that deletes the app.
- Every list is capped at 200: the overview's apps, the duplicate's app
  copies, the delete's app list and `projectStats`
  (`LIMIT 200 BY projectId`).
- The duplicate is one statement: a CTE inserts the project from the source
  row, a second inserts the apps from it, a third links the admin rule, and
  an empty result is the 404.
- The overviews are one Postgres query over the project rows (scalar
  subqueries for the open issues and apps, and the flags on a project's
  page: `projectDAO.overviews` for a page, `projectDAO.overview` for one
  project), then one ClickHouse query for all of them. `projectStats` takes
  the Postgres rows and reads only the apps they list: a deleted app's
  events stay until retention expires them (unless purged), and must not
  take one of a project's 200 rows from a live app. So the ClickHouse
  query waits for the Postgres one, on a project's page too. That query
  does not read every stored event or session: each release's first event
  and first session come from the `releases` projections on
  `benemetrics_events` and `benemetrics_metrics` (ClickHouse migration
  0014, one row per project, app and release or metric dimension), and the
  24h count reads only the last day, which the `(projectId, receivedAt)`
  sort key bounds. The projections need `deduplicate_merge_projection_mode` and
  `lightweight_mutation_projection_mode` set to `rebuild`: the tables are
  ReplacingMergeTree and `purgeApp` uses a lightweight `DELETE`. The
  subqueries name their tables with aliases: Drizzle drops table names from
  columns in a single-table select, which makes correlated references
  ambiguous.
- The delete runs two statements in one transaction, the one exception to
  one query per route: it deletes and returns the apps, then deletes the
  project. Apps do not cascade with their project (flags, segments,
  channels and links do), so an app created between the two statements
  makes the project delete fail its foreign key: a 409, with nothing
  deleted, instead of an app removed unseen, whose cached key and purge
  would be missed. A retry deletes it too. No lock is needed, and the
  order (apps, then the project) is the one an app delete locks in, so
  the two never deadlock. A single statement would need a contrived
  reference to the apps delete to fix that order.
- Creating a project or an app forgets nothing: the new links reach every
  cached source, and no cached answer is for a project that did not exist.
  A grant or rule write calls `forget(keys.scopes)`. A project or app
  delete calls `forgetApps`, which forgets the scopes (the app answers live
  there) and each app's cache roots.
