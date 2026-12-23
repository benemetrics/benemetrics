# Linear

An issue's detail, on the issue page and in the issues side panel, has one
button next to Resolve and Ignore. It is **Create in Linear** until Benemetrics
finds a ticket for the issue, then the ticket's identifier (`ENG-123`) as a
link to it. Both open in a new tab (`rel="noopener noreferrer"`) and show to
everyone who can see the issue, once an admin has connected Linear. With no
tracker connected the page shows no button at all, and makes no ticket or tag
request. An instance has one tracker, Linear or Jira
(`docs/features/jira.md`); the page asks `GET /api/tracker` which.

## Create in Linear

A plain link to Linear's own new-issue form, prefilled from the issue. It needs
no key and makes no request: the browser builds it
(`frontend/src/lib/linear-link.ts`).

`https://linear.new?title=…&description=…`, encoded with `URLSearchParams`.
When the Benemetrics project is linked to a Linear team (project page, "Linear
team" select, see `docs/features/jira.md#the-project-link` for the routes) it is
`https://linear.app/team/<team key>/new?title=…&description=…`, the form Linear
documents for a team. Without a link no team is preselected. The link holds the
team's id and key; deleting the connection drops it. An unknown team key in the
path is untested.

- **Title:** `<type>: <message>`, cut to 200 characters (never through an
  emoji). An issue whose title had no `Type: ` prefix reads `Error: <title>`.
- **Description:** Markdown, in blocks separated by a blank line. There is no
  stack trace.
  1. `[Open in Benemetrics](<issue page URL>)`, built from the browser's
     origin. It holds the issue's UUID. It is first so it is the last block to
     go, and so the lookup below can find the ticket by that UUID.
  2. A table of facts, each row left out when the issue has none: events,
     users affected (left out at zero, as for most server errors), first seen
     with its release, last seen with its release, environment, and the
     culprit as a code span. Dates are `YYYY-MM-DD` (UTC).
  3. One table per breakdown (below), top 3 values with their event and user
     counts, left out when it has no rows.
- **Breakdowns depend on the app's platform**, read from tags the SDK sends on
  its events (`GET /api/apps/:appId/issues/:id/tags/:key`, the top values of
  one tag with event and user counts, from ClickHouse):

  | Platform | Tables                          | Tags                     |
  | -------- | ------------------------------- | ------------------------ |
  | frontend | Top browsers, top OS            | `browser`, `os`          |
  | mobile   | Top devices, top OS versions    | `device`, `os`           |
  | backend  | Top servers, top runtimes       | `server_name`, `runtime` |
  | service  | none                            | none                     |

  An SDK that does not send those tags gets no table. The page asks for the
  two tags beside the lookup, each with its own request; the button never
  waits for them, and a failed or empty one is simply left out.
- **Cells:** capped at 120 characters, `|` escaped, newlines turned into spaces.
- **Length:** Linear documents no URL length limit. The link is capped at 2000
  characters; past that whole blocks are dropped from the end, never the link,
  and if the link alone is still too long the title is shortened.

## The ticket lookup

With a Linear connection, the issue page asks
`GET /api/apps/:appId/issues/:id/ticket`. The backend searches Linear's
GraphQL API (`https://api.linear.app/graphql`, `Authorization: <key>` without
`Bearer`, 10 seconds) for one issue whose description contains the Benemetrics
issue's UUID.

| Answer | Meaning                                                              |
| ------ | -------------------------------------------------------------------- |
| 200    | `{ identifier, url }`: the ticket                                    |
| 404    | no ticket, no tracker connected, or an issue that is not the app's   |
| 502    | Linear failed (non-2xx, GraphQL errors, timeout, 429)                 |

The page treats every answer but 200 as "no ticket" and shows Create in
Linear, so Linear being down never breaks the page. After a 502 it says
"Couldn't check Linear for an existing ticket" beside the button, since a
ticket may exist. It asks once when the page opens and again each time the
browser window regains focus, which is how a ticket created in the new tab
appears on return. Once it holds a ticket it stops asking.

One database query reads the tracker and its key, and it only returns them for an issue that
belongs to the app. The route can therefore only search for the id of an issue
the caller can already see, never for arbitrary text in the Linear workspace.
The key is never in a response, a log line or an error message: failures from
Linear are reduced to a fixed phrase or the HTTP status.

Limits worth knowing:

- Linear allows 2,500 requests an hour per API key, and the lookup runs on every
  issue-page view and refocus. There is no cache; a 429 shows the create
  button. A cache is the first thing to add if this is not enough.
- Linear documents no delay between creating a ticket and finding it by search.
  If the ticket is not found at once, the next refocus asks again.
- A ticket is found only while its description still contains the issue's UUID.
  A ticket whose description was rewritten is not found, and the create button
  shows again; a second click opens a second form.
- If several tickets contain the UUID, Linear's first is shown.

## The connection

Under **Settings → Integrations** (admins only) an admin pastes a Linear
personal API key. It lives in `connections` and `connection_linear_secrets`
(`db/schema/connections.ts`); at most one tracker connection, Linear or Jira,
exists per instance (a unique index over a constant, a second create of
either is 409). To switch trackers the page confirms, checks the new key
(`POST /api/settings/connections/linear/check`, 200 or 400, nothing stored),
deletes the connected one, then creates the other; a refused key or a failed
delete leaves the old one in place. Linear must accept a key (a trivial query, 400 otherwise, nothing
saved) on create and on every patch that carries one. Replacing the key is a
patch; there is no reading it back, since the API returns only that an
`api_key` is configured. Removing the connection (200 even if it is already
gone) makes the lookup answer 404 and the page show no tracker button until one is connected.

The key is stored sealed, not as text: AES-256-GCM with a fresh random IV per
write, as `v1:<iv>:<tag>:<data>` (`db/secret-box.ts`). The connections DAO seals
on create and update and opens it only in `trackerForIssue`. The master key is
`SECRETS_ENCRYPTION_KEY` (32 random bytes, base64: `openssl rand -base64 32`);
without it, creating a connection and the lookup fail. Changing the key makes
the stored one unreadable, so replace the key in Settings → Integrations after.
The Helm chart generates it, or takes `encryption.key` or a Secret named by
`encryption.existingSecret` (`docs/features/deployment.md`).
Alert connections (`docs/features/alert-connections.md`) are sealed the same way.

A personal key acts as the person who created it and reads everything that
person can, so create it from a dedicated "Benemetrics" Linear user.

## What it does not do

- It does not create tickets from Benemetrics or sync status either way: the
  first is the link above, the second is not built.
- It does not preselect a team.

The next step, a `linear` alert-channel type that creates tickets from alert
rules, and the plan to move other credentials (SMTP, Slack, Opsgenie,
VictorOps) onto connections, are not built.
