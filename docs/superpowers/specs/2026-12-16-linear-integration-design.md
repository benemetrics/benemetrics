# Linear integration: publish issues to a Linear board

Status: phase 1 approved to build (manual button). Later phases are designed here but need their own plan.

## Intent

Teams that triage in Linear should not run a second triage queue in
Benemetrics. An error becomes a ticket on the board where it gets an owner and
a sprint. Two ways to get there, both opt-in:

1. A button on the issue page opens Linear's own "new issue" form, prefilled.
   It needs no credentials.
2. An alert channel of type `linear` creates the ticket through Linear's API
   when an alert rule fires (for example a `new_issue` rule). Only people who
   can create channels and rules can turn this on.

Benemetrics remains the place to resolve or ignore; nothing syncs back.

## Goals

- A prefilled Linear form from the issue page, with no server work and no key
  (phase 1).
- Detecting that a ticket for the issue already exists in Linear, and showing
  it instead of the create button (phase 2).
- Automatic ticket creation through the existing alert rules and channels.
- One Linear credential for the whole instance, entered once by an admin, not
  once per project.
- A connection store that later projects reuse for SMTP, Slack, Opsgenie and
  VictorOps.

## Non-goals

- Two-way sync, webhooks from Linear, status mapping.
- Storing which ticket belongs to which issue (no `issue_tickets` table):
  Linear is the source of truth and phase 2 asks it each time.
- A public base URL setting, so automatic tickets carry no link back.
- Preselecting a team on the manual link.
- Jira.
- Moving any existing channel type onto connections.

## Anti-goals

- Flooding a board. Nothing creates tickets unless an admin adds a Linear
  channel and a rule targets it.
- Leaking the API key: it never appears in an API response, a log line or an
  upstream error text.
- Changing how the eight existing channel types store or deliver anything.

## Constraints

From `AGENTS.md`: write each DAO query in full (no auxiliary functions in
DAOs); one database query per route; plain endpoints, each serving one
resource; no `{ success: true }` bodies; deletes of something already gone
return 200; every read has a limit of at most 200 rows; migrations come from
`bunx drizzle-kit generate`; TDD; no code comments; each test in the lowest
layer that can show it (route logic in `backend/unit/`, queries in
`db/tests/`); no e2e run for this change. The architectural change (an
instance-wide connection store) was approved in conversation.

## Approaches considered

- **A. Linear as a plain alert-channel type, key on the channel.** Reuses
  everything, but the key is pasted per project, and the notifier signature
  (`Promise<void>`) cannot return a ticket URL.
- **B. A separate per-project issue-tracker connection with a ticket table
  and a synchronous create route.** Clean for Jira later, but it needs
  credentials for the manual path and duplicates the channel storage pattern.
- **C. Linear config inside `alert_channels` but outside the notifiers.**
  Leaks a non-alert type into the channel UI.

**Chosen:** the manual path is Linear's create link (no server), the automatic
path is a channel type, and the key lives in a new instance-wide connection
store. This takes the user's two decisions: opt-in automatic creation through
alert rules, and one key per instance. It drops the ticket table because
neither path needs to remember the ticket.

## Design

### 1. Manual link (frontend only, phase 1)

- A pure function builds `https://linear.new?title=<title>&description=<markdown>`
  with `URLSearchParams`. Title is the issue title. The description holds the
  app, fingerprint, last seen, the top stack frame and the issue page URL
  (from `window.location.origin`), which contains the issue's UUID.
- The issue UUID must appear verbatim in the description: phase 2 finds the
  ticket by searching Linear for it. Linear's create link has no documented
  `links` parameter, so the description is the only carrier.
- The button on the issue page opens it in a new tab with `rel="noopener"`.
- The description is truncated, keeping the UUID line, so the whole URL stays
  under a conservative length. Linear documents no limit and no encoding rules
  beyond `+` for spaces, so check newlines and Markdown by hand in Linear.
- No request to the backend. The team is not preselected: Linear takes it only
  from the path (`linear.app/team/ENG/new`), and no setting holds a team in
  phase 1. Parameters: https://linear.app/developers/create-issues-using-linear-new.

### 1b. Lookup (phase 2, needs a connection)

- `GET /api/apps/:appId/issues/:id/ticket` searches Linear's GraphQL API for
  an issue whose description contains the Benemetrics issue UUID, using the
  instance's Linear connection. Found: returns the identifier (`ENG-123`) and
  URL, and the page shows that link in place of the create button. Not found,
  no connection or Linear failing: the page shows the create button.
- One database query (the connection's key). Only found results are cached in
  Redis; misses never are. The page refetches when the tab regains focus, so
  the ticket appears when the user returns from Linear.
- Verify the `issues` filter on `description: { contains }` against Linear's
  current schema, including indexing delay and rate limits.

### 2. Connections (instance-wide credentials)

- Tables: `connections` (`id` uuidv7, `name`, `type`, `updated_at`),
  `connection_linear` (`connection_id` primary key, cascade) and
  `connection_linear_secrets` (`connection_id` primary key, `api_key`). Same
  one-to-one config and secrets pattern as the channels. `connection_linear`
  has no config columns yet; it exists so the pattern holds for later types.
- Admin routes under `/api/settings/connections`: list (cursor, `limit` at
  most 200), create, patch, delete. They return public fields and the names
  of configured secrets, never values. Patch merges: omitted secrets keep
  their stored value, `""` clears.
- Delete is blocked while a channel uses the connection: the channel's
  `connection_id` is `on delete restrict`, and the response (409) names the
  blocking channels, as the existing channel delete does for rules. Deleting a
  connection that is already gone returns 200.
- `GET /api/connections` for any authenticated user returns `id`, `name` and
  `type` only, so project writers can pick one in the channel form.
- A `settings` page section lists connections and has the create and edit
  forms.

### 3. The `linear` channel type

- `alert_channels` gets a nullable `connection_id` referencing `connections`
  (restrict). A `linear` channel requires it; the existing types leave it null.
- `AlertChannelType` and the `notifiers` record gain `linear`. Channel config
  gains `alert_channel_linear (channel_id, team)`; `team` is not a secret.
- Delivery (`findForDelivery`) merges the connection's `api_key` into the
  config when the channel has a connection. A missing connection fails the
  delivery with a log line carrying the channel identity and no upstream
  text.
- `sendLinear(notification, config)` posts to
  `https://api.linear.app/graphql` (hardcoded vendor endpoint, so no egress
  guard) with `DELIVERY_TIMEOUT_MS`, using the `issueCreate` mutation. Title
  is the issue title for issue triggers, otherwise the notification title.
  The description carries the notification message, the detail line and the
  app id.
- One ticket per `new_issue` firing. A `regression` rule creates a new ticket
  per regression; that is the rule author's choice and goes in the docs.
- The channel's "test" action creates a real Linear ticket titled "Test alert:
  <name>"; the form says so.

### 4. Frontend

- Channel form: a `linear` type with a connection picker (from
  `GET /api/connections`) and a team field. Icon and label in
  `frontend/src/lib/channels.ts` and `channel-icon.tsx`.
- Issue page: the "Create in Linear" button.

### 5. Docs

- New `docs/features/connections.md` for the store, the Linear channel and
  the manual link. `docs/features/projects.md` (alert channels notes) points
  to it.
- Note in the docs that a Linear personal API key acts as its owner, so the
  key should belong to a dedicated "Benemetrics" Linear user.

### 6. Tests

- `backend/unit/`: `sendLinear` with a mocked `fetch` (request shape, header,
  non-2xx throws without leaking the body), connection route validation, the
  channel route requiring a connection for `linear`.
- `db/tests/`: connection create, patch merge, delete blocked by a channel,
  `findForDelivery` merging the key, secrets never in public reads.
- Frontend: the URL builder (encoding, truncation) and the button.

## Order of work

1. Phase 1: the manual button. Frontend only, no key, no backend.
2. Phase 2: the connection store (table, admin routes and settings page) and
   the lookup.
3. Phase 3: the `linear` alert-channel type.
4. Next project: move SMTP, Slack `token`, Opsgenie `api_key` and VictorOps
   `api_key` onto connections one type at a time, with a data migration for
   existing secrets. Per-destination secrets (webhook URLs, routing keys,
   webhook `secret`/`headers`) stay on the channel. `projects.md` says no
   existing configuration is migrated; that rule changes then.

## Left to the builder

- Linear's `issueCreate` takes a team UUID, while users know the team key
  (`ENG`). Either accept the key and resolve it with a `teams` query at
  delivery, or accept the UUID. Recommended: accept the key and resolve it.
  Check Linear's current GraphQL schema and the exact `Authorization` header
  for personal keys.
- `db/schema/channel-config.ts` assumes every type has a config and a secrets
  table. `linear` has config but no secrets of its own, so add an empty
  secrets table or teach the helper to skip it, whichever is smaller. Do not
  refactor the helper beyond that.
- Whether `connection_linear` is worth keeping while it has no columns.
- Maximum URL length for the manual link.

## Calls made without the user, to check

- The manual button is always shown, even where no Linear connection exists.
  Cheap to gate later on `GET /api/connections`.
- Automatic tickets have no link back to Benemetrics (no public URL setting).
- The channel is not restricted to issue triggers; a `threshold` rule pointed
  at it creates a ticket per firing, and the docs say it is meant for
  `new_issue` and `regression`.
- The lookup searches by the issue UUID in the description, so it only finds
  tickets whose description kept that text.
