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
`OIDC_ADMIN_GROUP` claim) read and write every project.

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

An id outside the caller's scope is a 404, a write without write access a
403, and a DELETE outside the scope a 200 with no body.

## Lifecycle

- **Edit:** `PATCH` changes `name` and `description`; an empty body is a 400.
- **Duplicate:** copies the description and the apps' names and platforms.
  The copy is named `<name> (copy)`, with the source name cut to 193
  characters so the result stays within 200; a `name` in the body replaces
  it. Keys, setups, flags, channels and data are not copied (see
  [apps.md](apps.md#lifecycle)). A missing source is a 404.
- **Delete:** removes the project with its apps, flags, segments, channels
  and the grant and rule links to it. `purge=true` also queues each app's stored data for deletion,
  as for an app delete.

## Overviews

Each page loads in one request:

- `GET /api/projects/overview`, the projects page: a page of the projects in
  the caller's scope (cursor and limit as for the plain list).
- `GET /api/projects/:id/overview`, a project's page: that project with
  `canWrite`.

Each project carries its apps (`id`, `name`, `platform`), the number of
feature flags, the unresolved issues per app (`openIssues: [{ appId, count
}]`) and, from ClickHouse, each app's events in the last 24 hours and its
latest release (`events`). The browser sums them per project. When
ClickHouse fails, `events` is empty and the rest is still served.

`GET /api/projects/:id` stays a plain row: the app layout and the flags page
read it on every load for the name and `canWrite`, and need no counts.

## Implementation notes

- The duplicate is one statement: a CTE inserts the project from the source
  row, a second inserts the apps from it, and an empty result is the 404.
- Both overviews are `projectDAO.overview`, one Postgres query over the
  project rows (scalar subqueries for the flags, open issues and apps), and
  one ClickHouse query for all of them (`projectStats` takes a list of
  project ids). A project's overview is that query scoped to its id. The
  subqueries name their tables with aliases: Drizzle drops table names from
  columns in a single-table select, which makes correlated references
  ambiguous.
- The delete runs three statements in one transaction, the one exception to
  one query per route: it locks the project row, deletes and returns the
  apps, then deletes the project. In a single statement, an app created
  concurrently would be removed by the cascade without being returned, so
  its cached key and purge would be missed. The lock makes that app's insert
  wait and then fail its foreign key (409).
- Every project or app write calls `forget(keys.scopes)`; a delete also
  forgets each app's cache roots (`forgetApps`).
