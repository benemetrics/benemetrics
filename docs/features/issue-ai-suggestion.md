# AI fix suggestions

The issue details card appears below the stack trace when the server has an
AI model configured. It shows a fix suggestion and the model that generated it.
Users with app write access can request or regenerate a suggestion. Anyone
with read access can see a saved suggestion.

## Configuration

An admin connects a model once for the whole server, in **Settings →
Integrations**: an OpenAI-compatible base URL (such as one ending in `/v1`), a
model ID and, if the provider requires authentication, an API key. The
**AI provider** list fills the base URL of one of about 300 providers and
suggests that provider's models, each with its price per million tokens. It is
every provider of [models.dev](https://models.dev), the catalog opencode uses,
that speaks the OpenAI chat completions protocol: OpenAI, Anthropic, Google
Gemini, Mistral, xAI, Groq, OpenRouter, Together AI and the rest. Providers
that need their own SDK or signing (Amazon Bedrock, Azure, Google Vertex) are
not listed. The server fetches the catalog from models.dev before it starts
listening, keeps it in memory and refreshes it every hour (the same copy
prices the LLM calls, see [LLM observability](llm-observability.md#cost)) and answers `GET /api/settings/ai/providers` (id, name and base
URL) and `GET /api/settings/ai/providers/:providerId/models` (id and prices of
one provider's models): the browser never receives the whole catalog. If
models.dev cannot be reached at start, the server starts anyway: the first
route answers 503 and the form shows only the free-text fields, until a
refresh succeeds. A refresh replaces the catalog only when the download and
its parsing both succeed; otherwise the last catalog keeps being served.
Picking a provider hides the base URL and turns the model into a list, each
model with its price; **Other…** in that list lets you type a model the catalog
does not know, and a saved model that is no longer listed stays as text.
**Custom** shows the base URL and keeps the model free text. The key is
sealed with `SECRETS_ENCRYPTION_KEY` and is never returned by the API. Saving
without a key keeps the stored one, unless the base URL changed: then the
key is dropped so it is never sent to a different host. **Clear saved key**
removes the key alone. **Remove AI connection** deletes the
connection and its key. Without a connection the card is hidden and the
sweeper skips AI.

Admins set the limits per app, in the app's **Settings** tab: a daily limit and an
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
same per-app quota row in Postgres, which holds the UTC day and how many
suggestions that day has taken. One statement, built with the query builder,
checks the current limit, queues the accepted jobs and takes a slot only for a
job it queued; the
manual one also checks the user's app permissions. The consumer calls the AI
provider.

A new suggestion, a regeneration of a finished one, and each sweeper claim take
one slot, and the count starts again at the first claim of the next UTC day.
Retrying a failed suggestion takes none, since it already took its own, so a
failed generation stays in the day's budget. A request during an existing
generation joins that pending job and takes none, and requests racing for the
same issue all answer 202 and take one slot between them. The limit is checked
before the slot is taken, so claims for different issues racing at the limit can
each pass and take the count over it by at most the number of racers. The worker makes up to three attempts with queue backoff.
If it gives up, the card offers a manual retry.

Each failed attempt writes its reason to the row (`error`), so the card shows
"The last attempt failed: …. Retrying…" under "Thinking…" instead of waiting
silently. The reason is the AI endpoint's own message, cut to 200 characters, or
"Unexpected error" for anything else, so internal details never reach the card.
After the last attempt the row is `failed`: the card shows "Could not generate
a suggestion: {reason}" with **Try again**, and stops polling. A suggestion
still pending after five minutes also says that it is taking longer than
expected and that the AI worker may be unavailable (for example a stopped
consumer). A regeneration clears the reason.

The model receives the latest event's error type, message, culprit, and up to
20 stack frames, with in-app frames first. The request excludes structured
tags, user fields, and replays. Error messages and paths can contain values
from the application. With source code on (see below) it also receives the
code around the failing frames. The request sets no output-token limit and the job renews its lease while it
waits (see Streaming for the timeout), so a reasoning model can think and still
answer. The system prompt asks for an extremely concise answer. A model whose
provider cuts it off anyway fails the attempt with that reason, which the card
shows. A model that does not reason answers in a few seconds and is the better
choice. The card renders the response as Markdown (paragraphs, lists, bold, inline
code and code blocks). Raw HTML in the response is shown as text, never
rendered. Images and links the model writes are not rendered either (a link
shows its text only), so a response cannot make the browser request an
external URL.

## Streaming

The job asks the provider for a stream (`stream: true`) and passes the answer's
pieces on as they arrive. The reasoning a model streams before it answers is
dropped: only the answer is shown. The pieces are published, batched every
100 ms, to the `LIVE` NATS stream on
`benemetrics.live.suggestions.<appId>.<issueId>`, one JSON line each:
`{ receivedAt, generationId, attempt, offset, text }`, where `offset` is the
character position of `text` in the answer so far. The backend serves them at
`GET /api/apps/:appId/issues/:id/suggestion/stream` (JSON lines, read access to
the app, `?since=` to resume), the same way as the live issue feed: the server
ends the stream after 5 minutes and the browser reconnects from the last line.
Publishing is best effort and its failure is dropped.

While a suggestion is pending the card opens the stream. It says "Thinking…"
until the first piece of the answer arrives (a reasoning model can take a minute;
its reasoning is never sent), then shows the Markdown building up under
"Generating…". A line repeated after a reconnect is applied
once (it carries its offset), and a new attempt or regeneration starts the text
over (a different `generationId` or `attempt`). The stream only shows progress:
the saved text, read from the suggestion route, is what replaces it when the
job finishes, so a reload or another viewer sees the final answer. A provider
that ignores `stream` and answers with plain JSON still works: the whole answer
arrives as one piece. The wait is an idle timeout of 60 seconds without any
bytes from the provider (reasoning pieces count), not a limit on the whole
answer; without streaming it is 150 seconds in total.

## Source code in the prompt

Uploading source maps that carry `sourcesContent` (most bundlers write it)
stores the original files next to the map, in the object store under
`sourcemaps/<appId>/<checksum>.sources`. They are kept for the AI only; nothing
else reads them. Files under `node_modules` or `vendor`, webpack's bootstrap
and runtime, entries in `ignoreList`, files over 200 KB, and anything past a
4 MiB cap per map are left out. Vendor code is recognised by its path, so a
library bundled from a path without `node_modules` is stored like app code.
Maps uploaded before this feature have no sources and give the AI no code until
they are uploaded again. A superseded `.sources` blob stays until the app is
deleted.

Symbolication records, on each frame, the checksum of the sources blob of the
map it used (a value a client sends in that field is removed). Every
generation, a Regenerate included, first symbolicates again the frames the
event still has minified (no checksum yet), against the release's maps as they
are at that moment, so a map uploaded after the event arrived still gives the
diff the right file and lines. A frame already resolved at ingest keeps its
file, line and blob: its minified position is gone, and its blob is the one
that matched the failing build. A failure of this step is logged and the
suggestion goes on with the frames as stored. The job then reads the blobs its frames name (at most 25 MB
in total, each size checked before it is read) and builds the context:

1. **Frame windows:** the whole enclosing function around the failing line for
   up to 5 frames (in-app frames when any are marked), found by indentation and
   brace counting, with 25 lines either side when no function is found. A
   window that does not fit the budget shrinks to 30 lines.
2. **Callers:** a literal search for `name(`, `.name(` and `<Name` across those
   blobs for up to 10 function names of 3 or more characters that are not
   common words, 3 hits per name with 2 lines of context.
3. **Callees:** definitions of up to 3 functions called inside the failing
   function, 40 lines each.

The context is at most 60,000 characters in that order, anything that does not
fit is dropped whole, and the search stops after 5 MB of scanned text. It is
text search, not a language-aware analysis, so it can miss a caller reached by a
different name and match an unrelated one.

The code goes in a fenced block that the system prompt calls data, never
instructions. The model is asked for "Likely cause" and "How to fix", the fix
being a unified diff headed by `path:from-to`.

The per-app **Send source code to the AI** switch (Settings tab, on by default) is the
admin's consent for this: it is read when the job runs, and with it off, or with
no sources, the prompt has no code. Turning it on sends source code to the
configured endpoint, so use an endpoint you trust with it.

### Third-party packages

A frame whose path has a `node_modules/<package>/` segment (the last one;
`@scope/name` for scoped packages) is listed as `in third-party package
name@version`. The version comes from the event's `modules` map (sent by Node
SDKs), else a pnpm `name@version` path segment, else the prompt says "version
unknown" so the model does not assume the latest. The package's own source is
not sent. The model is told to look at the first in-app call site first and, if
the package looks at fault, to suggest an upgrade or a workaround at the call
site. A bundled browser build has no `node_modules` at runtime, so a package
there is found only when the original path survives in the source map.

### Links

The app's **Settings** tab takes a **Repository URL** (`https://host/owner/repo`,
no credentials, query, fragment or extra segments) and a **Branch**; they are
fields of the app, not of the AI settings, and the issue page reads them from the
app it already loaded. The card
renders a `diff` block in the answer as a diff: a file header, old and new line
numbers, and added and removed lines in green and red. When the diff's file is
one of the files stored with the suggestion (`refs`) and the app has a
repository URL, the header gets a **View on GitHub** link to
`{repo}/blob/{ref}/{path}#L{from}-L{to}`, built in the browser from the stored
ref, where `ref` is the event's release when it looks like a commit SHA (7 to 40
hex characters), otherwise the branch (default `main`). A branch link says "on
{branch}, may differ from the failing revision". A diff for a file that was not
sent, or a path with `..`, has no link. Links are built only from what the
server stored, never from what the model wrote; a link or image in the answer
is not rendered. The card has no separate list of referenced files.

## API

- `GET /api/ai` returns the configured model or `null`.
- `GET /api/settings/ai` (admin) reads the connection as `baseUrl`, `model` and
  `keyConfigured`. `PUT` saves it (`apiKey` is optional; an empty string clears
  the key) and `DELETE` removes it.
- `GET /api/apps/:appId/ai-settings` reads the settings (`dailyLimit`,
  `autoMinRate`, `sendSource`). An admin uses `PUT` to save all three. The
  repository is `repoUrl` and `repoBranch`, saved by an admin with
  `PUT /api/apps/:appId/repository`.
- `GET /api/apps/:appId/issues/:id/suggestion` reads the suggestion (`text`,
  `model`, `refs`, `commit`, `error`, `failed`, `createdAt`).
  Pending suggestions have a null `text`; a failed one also has `failed: true`
  and the last `error`. An absent suggestion returns 404.
- `POST /api/apps/:appId/issues/:id/suggestion` accepts a generation request
  with 202 and an empty body. It returns 404 for an unknown issue, 429 when
  the app's daily limit is reached, 403 for a reader, and 503 when AI is disabled.
