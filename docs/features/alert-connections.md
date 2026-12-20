# Alert connections

An alert channel needs credentials: an SMTP login, a Slack token, a webhook
address, a PagerDuty key. Project writers create channels, so they would see
and set those. They do not: an admin registers each credential once as an
**alert connection** under Settings → Integrations, and a channel picks one.

## What a connection holds

`alert_connections` (`db/schema/alert-connections.ts`): `name`, `type` (one of
the eight channel types, fixed at creation), `config` (readable by admins) and
`secrets` (an object of field → sealed value). Each secret is
`sealSecret(JSON.stringify(value))`, AES-256-GCM like the tracker keys
(`db/secret-box.ts`, master key `SECRETS_ENCRYPTION_KEY`); the API returns only
the names of the secrets that are set. The webhook `headers` secret is an
object, which is why the value is JSON.

| Type | Config | Secrets | The channel adds |
| --- | --- | --- | --- |
| email | host, port, user | password | from, to |
| slack | | token, webhookUrl | channel |
| pagerduty | | routing_key | severity, custom_details |
| webhook | | url, secret, headers | |
| rocketchat | | webhookUrl | |
| opsgenie | region | api_key | priority, responders, tags |
| msteams | | webhookUrl | |
| victorops | | api_key, routing_key | message_type, entity_display_name |

The keys live in `shared/alert-connections.ts`, used by the routes and the
forms. A connection is complete with: email `host`; Slack `token` or
`webhookUrl`; PagerDuty `routing_key`; webhook `url`; Rocket.Chat and Teams
`webhookUrl`; Opsgenie `api_key`; VictorOps `api_key` and `routing_key`. A
channel needs an email's `from` and `to`; nothing else.

## Routes

| Route | Who | Does |
| --- | --- | --- |
| `GET /api/settings/alert-connections` | admins | a page (`cursor`, `limit`), newest first: `{ id, name, type, config, secretsConfigured, updatedAt }` |
| `POST /api/settings/alert-connections` | admins | `{ name, type, config?, secrets? }`; 400 for a key the type does not have or a missing required one |
| `PATCH /api/settings/alert-connections/:id` | admins | `{ type, name?, config?, secrets? }`; `type` must match the row (else 404); config merges, an omitted secret keeps its value, `""` clears one; clearing a key the type requires is 400 |
| `DELETE /api/settings/alert-connections/:id` | admins | 200, also when gone; 409 `Connection is used by channels` while a channel uses it (the foreign key is `on delete restrict`) |
| `GET /api/alert-connections` | any signed-in user | `{ id, name, type }` only |

Channels take `{ name, connectionId, config? }` (`POST`/`PATCH
/api/projects/:id/channels`); their type is the connection's. A connection that
does not exist is 404.

## Delivery

The notification message names the channel only. `handleNotification` reads the
channel joined to its connection, opens the secrets and hands the notifier one
merged config (connection config, secrets, channel fields), so a rotated
credential applies to deliveries already queued. A channel without a connection
fails delivery like an incomplete one: it is retried and then dropped, and the
log names the channel id, never a credential.

## Upgrading

No credential is carried over. The migration drops the per-type secrets tables
and the columns that moved to connections (an email's host, port and user, a
webhook's URL, Opsgenie's region, VictorOps' routing key). Existing channels
keep their name, type, rule links and their own fields, and show "incomplete"
until a writer picks a connection; an admin adds the connections first.
Alert delivery now needs `SECRETS_ENCRYPTION_KEY`, as the trackers do (the Helm
chart generates it, or takes `encryption.key` or `encryption.existingSecret`).

## What it does not do

- A connection has no test button; a channel's does.
- A stored secret cannot be cleared from the page (only replaced); the API can.
- Only admins read a connection's config; writers see names.
