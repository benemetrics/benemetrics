# LLM observability

An **AI app** (platform `ai`) records what an AI feature does in production:
each model call, tool call and agent step, with its tokens, cost, latency,
user, feature, release and the feature flags that were active. The data comes
from any OpenTelemetry-instrumented app; there is no Benemetrics SDK to adopt.

## Sending data

An AI app uses the same intake as every OTLP app (see
[Apps](apps.md#sending-data)): `POST /api/:id/otlp/v1/traces` as JSON or
protobuf, or OTLP over gRPC on `OTLP_GRPC_PORT` (4317). The key goes in
`x-glitchlog-key`. While the app has no calls, the **Performance** tab prints the
exporter environment variables for each of the three transports.

A request carries at most `INGEST_MAX_OTLP_SPANS` spans (413 over, and the
protobuf decoder stops counting there, so a body of empty spans cannot be made
to allocate more); one nested too deeply to read is a 400. The gRPC listener
serves 32 streams at a time per connection and cancels one that stalls for 30
seconds. A span with no trace or span id is skipped, and one with no start time
is placed at the time it arrives.

Spans are recognised by the OpenTelemetry GenAI conventions (`gen_ai.*`),
which are still in Development stability. Both the current and the older
attribute names are read (`gen_ai.provider.name` / `gen_ai.system`,
`gen_ai.usage.input_tokens` / `prompt_tokens`, and so on).

Text fields other than the prompt are cut to 200 characters, a call keeps at
most 20 flags, and a token count above a trillion is stored as a trillion, so one
exporter cannot make the rows or the rollup grow without bound.

| Row field      | Source                                                                          |
| -------------- | ------------------------------------------------------------------------------- |
| `kind`         | `execute_tool` → `tool`; `invoke_agent`, `create_agent`, `invoke_workflow` → `agent`; any other operation name or a request model → `generation`. Other spans are not stored as calls. |
| `model`        | `gen_ai.response.model`, else `gen_ai.request.model`                            |
| tokens         | input, output, `cache_read` as cached tokens, and `gen_ai.usage.reasoning.output_tokens` as reasoning tokens (already counted in output) |
| `finishReason` | the first of `gen_ai.response.finish_reasons`                                   |
| `source`       | `benemetrics.source`, else resource `service.name`: which app or service made the call |
| `userId`       | `user.id`, else `enduser.id`                                                    |
| `sessionId`    | `gen_ai.conversation.id`, else `session.id`                                     |
| `feature`      | `benemetrics.feature`, else `gen_ai.workflow.name`, else `gen_ai.agent.name`    |
| `release`      | resource `service.version`                                                      |
| `environment`  | resource `deployment.environment.name`, else `deployment.environment`           |
| `flags`        | `feature_flag.evaluation` events on the span and its ancestors; nearest wins    |

The same spans still become transactions, so traces and the usual performance
metrics keep working; the call row is an extra projection.

Every span that failed raises an [issue](issues.md) in the app (as it does for every
platform's OTLP traces, see [Apps](apps.md)), so it is triaged, counted
and alerted on like any error: a span with status error, or one that recorded
an `exception` event, whatever its kind (model call, tool, agent, or any other
span of the trace). The issue is titled `<error.type>: <span name> failed`
(`error.type`, else the exception event's `exception.type`, else `SpanFailed`)
and is grouped by span name and that type; its event carries the trace and span
ids, the model and provider when the span has them, the release and the
environment. The event id comes from the span, so a retried export stores it
once. On an AI app the issue page links the trace of the event it shows
(the latest one, or the one it was opened from) to its
[call details](#the-pages), a "View LLM trace" link above the issue.

Benemetrics sends its own AI fix suggestion calls to an AI app this way, when
`SENTRY_DSN_AI` is set ([Self-tracking](self-tracking.md#ai-calls)); it is the
quickest way to see real data in these pages.

## Prompt content

`aiConfig.contentMode` decides what is stored in `input` and `output`:

- `off` (default): nothing. Tokens, cost and timing are still stored.
- `redacted`: content with every `redactions` pattern replaced by `[redacted]`.
  Patterns are linear-time regular expressions, validated on save (400).
- `full`: content as sent.

Changing the mode applies to the calls that arrive afterwards. What is already
stored stays as it was stored: switching to `off` does not erase it, and call
details keep showing it.

Content is cut at 32,768 characters. For tool calls the content is the
arguments and the result. A failed call's status message follows the same mode,
because providers often echo the prompt in it; the `error.type` attribute is
always kept. Redaction runs at ingest, before anything is stored.

The prompt attributes (`gen_ai.input.messages`, `gen_ai.output.messages`,
`gen_ai.system_instructions`, tool arguments, results and definitions, and the
older `gen_ai.prompt` / `gen_ai.completion`) are removed from the spans an AI app
turns into transactions, so they never reach the events table whatever the mode.
When the mode is **off** the spans also keep only the attributes known not to
carry content: `gen_ai.*`, `benemetrics.*`, `feature_flag.*`, `exception.*`,
`sentry.measurement.*`, `user.id`, `enduser.id`, `session.id` and `error.type`.
Any other span attribute (`input.value`, `llm.input_messages.*`, `http.url`, …) is
dropped then, because an instrumentation can put a prompt under any name; the
resource's attributes (`service.*`, `deployment.*`) stay. In **redacted** and
**full** the other attributes are kept as tags, and the redaction patterns do not
apply to them. Token counts are stored as whole, non-negative numbers; anything
else counts as 0.

## Cost

Cost is computed at ingest, in USD per million tokens, from the price of the
model in [models.dev](https://models.dev), the open price database that
opencode also uses: about 10,000 models of 300 providers. The server fetches
the database from models.dev before it starts listening, refreshes it every
hour and keeps the prices in memory (a refresh replaces them only when the
download and its parsing both succeed; a request never fetches), the same copy that serves the AI connection's provider and model lists (see
[AI fix suggestions](issue-ai-suggestion.md#configuration)). A call is priced
by its provider (`gen_ai.provider.name`, falling back to `gen_ai.system`) and
its model. The provider is the models.dev id (`openrouter`, `togetherai`,
`fireworks-ai`, ...), or the OpenTelemetry name for the first-party ones
(`openai`, `anthropic`, `gcp.gemini`, `mistral_ai`, `x_ai`, `deepseek`,
`groq`, `cohere`, `perplexity`); `aws.bedrock`, `azure.ai.openai`,
`gcp.vertex_ai`, `ibm.watsonx.ai` and the older `gemini` and `xai` are
accepted as aliases. The model is the exact name, or a listed name followed by
a date, a version number or `-latest` (`gpt-4o-2099-01-01`), never another
variant (`gpt-4o-audio-preview-x` is not `gpt-4o`). Each model has one flat
rate: long-context tiers are not modelled. Cached input tokens (counted in
the input tokens, never more than them) are priced at the model's cache-read
rate when models.dev lists one, and at the input rate when it does not. There is no per-app price. A call
to a provider or model models.dev does not list (it lists current models
only), without tokens, or made while no download has ever succeeded (models.dev was unreachable at
start and since), has a `null` cost, which the pages show as `—` and which counts
as nothing in totals. The cost is stored with the call: a later price change
does not reprice it.

## Storage

Calls live in `benemetrics_llm_calls` (ClickHouse, ReplacingMergeTree on
project, app, start time, trace and span), fed from NATS `benemetrics.llm.calls`
like the other sources. The store follows the events retention and is purged
with its app or project. A redelivered span replaces its own row.

The table is partitioned by the day of the call, so the retention drops whole
days and a read of `FINAL` merges one day at a time, and a bloom-filter index on
the trace id keeps opening a trace from reading the app's history. A call
that started more than 30 days before it arrived, or a day after, is dropped on
the way in, so one batch never spans more partitions than ClickHouse accepts.

### Hourly rollup

`benemetrics_llm_hourly` (ReplacingMergeTree on a version) holds, per app and
hour, the generations' calls, tokens, cost, errors and latency quantiles by
model, feature, source, release, environment and status. Usage reads it when
the window is longer than two days and the request neither groups by user nor
filters on one (the rollup has no user): the totals, the table and the cost
chart of a 7 or 30 day window read hundreds of rows instead of every call, and
cost no more as volume grows. Shorter windows, a user, the calls list, the
costliest calls and flag arms still read the calls; the score reads join them
to the scores.

A sweep (`backend/llm-rollup.ts`, every minute, one replica at a time through a
Redis lock) keeps it current: it recomputes every hour of every app that
received a call in the last half hour, from the calls with their duplicates
collapsed, and the newer count replaces the older one. So a batch an exporter
or NATS delivers twice is counted once, the figures equal those of the calls,
and a run can be repeated or missed. A call shows in the rollup within a minute or two
of arriving. A start and the first run of every hour also recompute the last day, so a call
that arrives more than a half hour late stays out for at most an hour; one
older than a day stays out. An index on when a call was received (`receivedAt`)
keeps the sweep from reading the table.

The rollup counts by whole hours (the hour that holds the window's start is
included), and its p50 and p95 are approximate (a `quantilesDD` sketch, within 1% of the exact value at any latency). It follows
the events retention and is purged with its app or project like the other
tables.

## Scores

A score is a name and a value attached to one span: a number, a boolean (stored
as 1 or 0, labelled `true` or `false`) or a category (stored as its label, with
no number), plus an
optional comment (2,000 characters). Its **source** says who gave it: `user`
(an end user's thumbs, sent by the app), `code` (a check in the app), `judge`
(an evaluator outside Benemetrics), or `human` (a reviewer in the UI).

- An app sends one with `POST /api/:id/llm/scores` and its key, like telemetry.
  The body is `{traceId, spanId, name, value, comment?, source?}`; `source`
  defaults to `user` and cannot be `human`. Only an AI app takes scores (400
  otherwise). A score may arrive before its call; the two meet at read time.
- A reviewer with write access sends one through
  `POST /api/apps/:appId/llm/scores`, which always records source `human`.
- Scores travel through NATS into `benemetrics_llm_scores`
  (ReplacingMergeTree on project, app, trace, span, name and source, versioned
  by arrival time). Sending the same name and source again replaces the earlier
  score, so a changed mind is a new request. There is no delete. The reviewer is
not recorded: a call has one `human` score per name, and the last one to arrive
wins, whoever sent it. The table
  follows the events retention and is purged with its app or project.

A call carries no scores: they are their own collection, `GET /llm/scores`
(`traceIds`, 1 to 100 trace ids, repeated or comma-separated, and `limit` 1 to
100 with a `cursor`), which returns `{data, nextCursor}` of `{traceId, spanId,
name, source, value, label, comment}` ordered by trace, span, name and source.
The pages read it for the calls they show, in a request of their own after the
calls. `/llm/calls` filters by `score` (a name),
`maxScore` (with `score`: a value at or below it) and `reviewed`
(`true`: has a `human` score; `false`: has none). `sort=cost` returns the costliest priced
calls of the window instead, most expensive first, with no next page (`limit`
caps it); it takes no cursor.

## Rating

Each model call of a call details page has a "Rate this call" section: a
thumbs up and a thumbs down, and a comment. The call's saved rating is lit
(the `human` score `review`, read with the call) and its saved comment is in
the input. Clicking a thumb saves the rating with the saved comment; editing
the comment shows a save icon inside the input (or press Enter), which saves
the comment with the current rating and nothing else. A comment needs a rating
first, since a score always has a value. The page needs write access to rate. The score
is eventually consistent (it reaches the lists after NATS delivers it). The
Traces tab filters the calls by review (`reviewed`): not reviewed, to find what
still needs a look, or reviewed.

## Replay

The call details page is the replay: the steps of a conversation as a tree, with the
messages of each step rendered by role (the current GenAI message shape and
the older `{role, content}` one; anything else is shown as stored). The page's
address is the share link, and it opens only for people with access to the app.
**Copy as JSON** puts the trace as the API returned it on the clipboard.
Running a stored call again against another model is not built: it needs
provider credentials.

## Score trends

`GET /llm/scores/usage` returns, per group and score name, how many scores
there are, how many carry a number, and their mean. `groupBy` is `none`,
`model`, `feature`, `release`, `day` (the day the call started) or `arm` (the
variant of the `flag` sent with it, required exactly then). It joins
scores to calls, so a score whose call is outside the window or not stored
does not count. It returns at most 100 rows, the groups of the most recent call first (a release by its last call, not by its name). The overview page shows it as **Scores by** release, day, model
or feature.

## Flag arms

A flag in the same project can split an AI app's traffic, for example between
two prompts or models. The app's exporter records the arm the user got as a
`feature_flag.evaluation` span event (`feature_flag.key` and
`feature_flag.result.variant`, which must be the variant key) on the call or any
span above it; the call keeps it in `flags`.

`GET /llm/flags/:flagKey/arms?from=&to=` returns one row per arm for the
generations carrying that flag: calls, traces, errors, tokens, cost (null when
no call of the arm is priced), p95 latency, and the mean and count of
each numeric score. Tool and agent spans are left out. It returns at most 100
arms and 100 score names per arm.

The flags page shows it as step 4, **LLM**, under the flag's results, when the
project has an AI app (a picker appears with more than one) and for the last
24 hours, 7 or 30 days. Arms are compared **per trace**, not per call, because
a prompt change can change how many calls a conversation takes: cost and tokens
per trace, error rate per call, p95 latency, and each score's mean. Error
rate, cost per trace and p95 carry their change against the baseline arm (the
variant whose value is the flag's default). The window ends when you open it
or change it; reopen to move it forward. The comparison is not tested for
significance: the numbers are the arms' own, and the conversion results above
remain the only test.

## API

Routes under `/llm` live at `/api/apps/:appId/llm`. They need read access to the app, except `POST /llm/scores`. A `limit` is 1 to 100; a trace read returns at most 200 calls.

| Route                              | Returns                                                                      |
| ---------------------------------- | ---------------------------------------------------------------------------- |
| `GET /llm/calls`                   | `{data, nextCursor}`: calls without content, newest first, filterable by model, user, feature, source, release, environment, kind, status and time |
| `GET /llm/usage`                   | `{data}`: calls, tokens in/out/cached/reasoning, cost, latency and the first and last call (`firstSeen`, `lastSeen`; to the hour when the rollup answers), grouped by `none`, `model`, `user`, `feature`, `source`, `release`, `environment`, `hour` or `day` (time groups answer oldest bucket last, at most 200; `release` answers the 100 releases called most recently, latest call first; the others the 20 with most calls) |
| `GET /llm/traces/:traceId`         | `{data}`: the first 200 calls of one trace with content; 404 when empty      |
| `GET /llm/flags/:flagKey/arms`     | `{data}`: per arm calls, traces, errors, tokens, cost, p95 (its scores: `/llm/scores/usage?groupBy=arm&flag=`) |
| `GET /llm/scores`                  | `{data, nextCursor}`: the scores of up to 100 traces, paged                  |
| `GET /llm/scores/usage`            | `{data}`: `{key, name, scores, numeric, mean}` per group and score name      |
| `POST /llm/scores`                 | A human score (write access); no body in the answer                          |
| `POST /api/:id/llm/scores`         | A score from an app, with its key                                            |
| `PUT /api/apps/:appId/ai-config`   | Saves `aiConfig` (admin with write access)                                  |

## The pages

- **Performance** (an AI app has no separate LLM tab): the usual transaction
  metrics and latency, then the LLM part: calls, cost and tokens for the
  window, a chart of the cost per hour (windows up to 7 days) or per day (30
  days), with an empty bar where nothing was called, a usage table grouped by
  one dimension (clicking a row filters the page's figures and offers a "View
  calls" link to the Traces tab), the most expensive calls and the score
  trends. Latency and error totals are not repeated there. Where there are no
  calls or no scores yet, it shows the exporter snippet and the score request.
- **Traces** (an AI app only): the calls, newest first, 24 hours by default
  (or 1 hour, 7 or 30 days), each linking to its details, with a status filter,
  a review filter and a "Load more" button. The window and the filters
  (`model`, `userId`, `feature`, `source`, `release`, `environment`, `status`,
  `reviewed`) are in the address, so a filtered list can be linked; each
  filter set shows as a pill that removes it. The Events tab stays the list of
  the app's events: one per trace (the root span's transaction, holding the
  trace's other spans) and the events SDKs send.
- **Releases**: the same page as the other apps' ([Releases](releases.md)), built
  from the app's events (a trace's root transaction carries the resource's
  `service.version`), with no crash-free (an AI app has no sessions of that
  kind). The fourth card is the cost of the last 30 days instead, and each
  active or dead release adds a line from its calls: calls, cost, cost per
  call, tokens, error rate, p95 latency and the mean of each score. It reads
  `GET /llm/usage` and `GET /llm/scores/usage` grouped by `release` over the
  last 30 days, beside the releases routes; a release with no call in that
  window shows no such line.
- **Call details** (`/traces/:traceId`): the steps of one trace as a tree with
  tokens, cost, latency, flags and errors, and the content when it is stored, a
  rating section on each model call, and a link back to the Traces tab.
- **Settings** (admins): the AI card; for an AI app, its prompt content (the
  content mode and the redactions) is in that card, under the same Save.

## Not built yet

- LLM-as-judge evals and re-running a stored call against another model:
  both need provider credentials managed by an admin.
- A significance test for the arms' cost, latency and scores, and a promote
  guard that refuses a winner that regresses them.
- A prompt version attribute, and regression alerts after a release or flag
  change.
- A signal of whether an AI fix suggestion was used: whether the developer
  opens the pull request with its diff, rather than a thumbs rating on the
  suggestion's card.
