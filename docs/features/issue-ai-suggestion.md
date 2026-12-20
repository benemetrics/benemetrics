# AI fix suggestions

The issue details card appears below the stack trace when the server has an
AI model configured. It shows a fix suggestion and the model that generated it.
Users with app write access can request or regenerate a suggestion. Anyone
with read access can see a saved suggestion.

## Configuration

An admin connects a model once for the whole server, in **Settings →
Integrations**: an OpenAI-compatible base URL (such as one ending in `/v1`), a
model ID and, if the provider requires authentication, an API key. The key is
sealed with `SECRETS_ENCRYPTION_KEY` and is never returned by the API. Saving
without a key keeps the stored one, unless the base URL changed: then the
key is dropped so it is never sent to a different host. **Clear saved key**
removes the key alone. **Remove AI connection** deletes the
connection and its key. Without a connection the card is hidden and the
sweeper skips AI.

Admins set the limits per app, in the app's **AI** tab: a daily limit and an
optional minimum events-per-minute rate. A blank rate disables automatic
suggestions. A rate requires a daily limit. A limit by itself applies to manual
suggestions. With both fields blank, users with write access can still request
suggestions manually.

## Generation

Opening issue details reads the stored suggestion. Clicking **Suggest a fix**
or **Regenerate** queues a job and the card polls every two seconds while it is
pending.

After alert evaluation, the existing alert sweeper checks apps with a rate
configured and budget remaining. It counts distinct occurrences from the
last 15 minutes, divides by 15, and ranks qualifying issues by occurrence
count. Only unresolved issues whose latest occurrence is error or fatal and
that have no suggestion record qualify. A settings change invalidates any
candidate page evaluated with the old rate. The AI phase stops starting more
work after ten seconds so a large candidate set cannot keep the alert sweeper
paging indefinitely. Manual requests and the sweeper reserve slots in the
same per-app quota row in Postgres. An upsert checks the current limit,
reserves slots, and queues accepted jobs in one statement. The manual
statement also checks the user's app permissions. The consumer calls the
AI provider.

The quota row stores issue IDs for the current UTC day and resets on the
first reservation of the next day. On upgrade, the first reservation carries
over existing suggestions created that day. Pending and failed generations
count toward the quota. Requesting the same issue again on the
same day uses the same slot. A request during an existing generation joins
that pending job. The worker makes up to three attempts with queue backoff.
If it gives up, the card offers a manual retry and the issue retains its
budget record.

The model receives the latest event's error type, message, culprit, and up to
20 stack frames, with in-app frames first. The request excludes structured
tags, user fields, and replays. Error messages and paths can contain values
from the application. The request allows up to 2000 output tokens, so reasoning models have room to
think and still answer; a model that runs out fails with a clear message in the
consumer log. The card renders the response as Markdown (paragraphs, lists, bold, inline
code and code blocks). Raw HTML in the response is shown as text, never
rendered. Images and links the model writes are not rendered either (a link
shows its text only), so a response cannot make the browser request an
external URL.

## API

- `GET /api/ai` returns the configured model or `null`.
- `GET /api/settings/ai` (admin) reads the connection as `baseUrl`, `model` and
  `keyConfigured`. `PUT` saves it (`apiKey` is optional; an empty string clears
  the key) and `DELETE` removes it.
- `GET /api/apps/:appId/ai-settings` reads the settings. An admin uses
  `PUT` to save them.
- `GET /api/apps/:appId/issues/:id/suggestion` reads the suggestion.
  Pending suggestions have a null `text`. An absent or failed suggestion
  returns 404.
- `POST /api/apps/:appId/issues/:id/suggestion` accepts a generation request
  with 202 and an empty body. It returns 404 for an unknown issue, 429 when
  the app's daily limit is reached, 403 for a reader, and 503 when AI is disabled.
