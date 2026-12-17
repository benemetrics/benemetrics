# Jira

An issue's detail has one tracker button next to Resolve and Ignore. When Jira
Cloud is the connected tracker it is **Create in Jira** until Benemetrics finds
a ticket for the issue, then the ticket key (`OPS-12`) as a link to it. Both
open in a new tab (`rel="noopener noreferrer"`). With no tracker connected
there is no button. An instance has one tracker, Linear or Jira, chosen by an
admin under Settings → Integrations; the page asks `GET /api/tracker` (any
signed-in user) for `{ type }` and, for Jira, the site, project id and issue
type id. It never receives the email or the token.

## Create in Jira

A plain link to Jira's create form, prefilled from the issue. It needs no
credential and makes no request: the browser builds it
(`frontend/src/lib/jira-link.ts`).

`<site>/secure/CreateIssueDetails!init.jspa?pid=…&issuetype=…&summary=…&description=…`,
encoded with `URLSearchParams`. `pid` and `issuetype` are the numeric ids
picked in the connection form.

Atlassian documents this link only in old, unsupported articles and disabled it
in Data Center 9.0+; Jira Cloud behaviour is not guaranteed. If Jira ignores
the description or the link stops working, the fallback is to create the ticket
from the backend with the token (not built).

- **Summary:** `<type>: <message>`, cut to 200 characters (never through an
  emoji).
- **Description:** Jira wiki markup, in blocks separated by a blank line, with
  no stack trace: `[Open in Benemetrics|<issue page URL>]` first (it holds the
  issue's UUID, which the lookup searches for), a table of facts
  (`|*Events*|42|`, culprit as `{{code}}`), then one table per breakdown
  (`||Browser||Events||Users||`), the same breakdowns per platform as Linear
  (`frontend/src/lib/tracker-breakdowns.ts`).
- **Escaping:** `\ | [ ] { } * _ ~ ^ + ? !` are backslash-escaped in every value;
  values are capped at 120 characters with newlines turned into spaces.
- **Length:** capped at 2000 characters like Linear's link: whole blocks are
  dropped from the end, never the link, then the summary is shortened.

## The ticket lookup

The issue page asks `GET /api/apps/:appId/issues/:id/ticket`. For Jira the
backend calls `GET <site>/rest/api/3/search/jql` with
`description ~ "\"<issue uuid>\""`, `maxResults=1`, `fields=key`, Basic
authorization with the account email and token, 10 seconds
(`backend/jira.ts`).

| Answer | Meaning                                                              |
| ------ | -------------------------------------------------------------------- |
| 200    | `{ identifier, url }`: the key and `<site>/browse/<key>`             |
| 404    | no ticket, no tracker connected, or an issue that is not the app's   |
| 502    | Jira failed (non-2xx incl. 401/403, unreadable answer, timeout)      |

The page treats every answer but 200 as "no ticket" and shows Create in Jira;
after a 502 it says "Couldn't check Jira for an existing ticket". Failures log
`[jira] lookup failed for issue <id>: <fixed message>`, never Jira's body or
the token.

Jira Cloud can answer 200 with no results to a revoked token, which looks like
"no ticket". The connection form therefore checks the token with
`GET /rest/api/3/myself` before saving.

To verify on a real site (not done yet): that the link honours `description`
and wiki markup, that a UUID phrase search finds the ticket, and how long Jira
takes to index a new one.

## The connection

Under **Settings → Integrations** (admins only) the Jira tab takes the site
(`yourteam.atlassian.net`; the page normalises it to `https://…`), the account
email, an API token, then loads the projects and issue types from Jira for two
dropdowns. Rows live in `connections`, `connection_jira_config` (site, email,
project id and key, issue type id; readable) and `connection_jira_secrets` (the
token, sealed with AES-256-GCM like the Linear key, `db/secret-box.ts`, master
key `SECRETS_ENCRYPTION_KEY`).

- The site must match `^https://[a-z0-9-]+\.atlassian\.net$` exactly (no path,
  port, credentials or other host), on create and on both dropdown routes
  (`POST /api/settings/connections/jira/projects` and `/issue-types`), because
  the server calls it.
- Editing a connected Jira replaces the whole configuration in place
  (`PUT /api/settings/connections/:id/jira`): the form opens with the saved site
  and email, and the token is never shown, so a change needs a new token, then
  Load projects and a project and issue type again. Jira must accept the new
  site, email and token (400 otherwise, nothing saved); 404 for an unknown or a
  Linear connection. Removing is 200 even when already gone.
- One tracker per instance: connecting Jira while Linear is connected asks, then
  removes Linear and creates Jira.
- A token acts as the person who created it, so create it from a dedicated
  Atlassian account.
- The Helm chart does not carry `SECRETS_ENCRYPTION_KEY` yet: use
  `backend.extraEnv`.

## What it does not do

- It does not create tickets from Benemetrics or sync status.
- It does not support Jira Data Center/Server.
- It does not use a cache: every issue-page view and refocus searches Jira.
