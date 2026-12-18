# LLM observability

An **AI app** (platform `ai`) records what an AI feature does in production:
each model call, tool call and agent step, with its tokens, cost, latency,
user, feature, release and the feature flags that were active. The data comes
from any OpenTelemetry-instrumented app; there is no Benemetrics SDK to adopt.

## Sending data

An AI app uses the same intake as every OTLP app (see
[Apps](apps.md#sending-data)): `POST /api/:id/otlp/v1/traces` as JSON or
protobuf, or OTLP over gRPC on `OTLP_GRPC_PORT` (4317). The key goes in
`x-glitchlog-key`. The **LLM setup** tab prints the exporter environment
variables for each of the three transports.

Spans are recognised by the OpenTelemetry GenAI conventions (`gen_ai.*`),
which are still in Development stability. Both the current and the older
attribute names are read (`gen_ai.provider.name` / `gen_ai.system`,
`gen_ai.usage.input_tokens` / `prompt_tokens`, and so on).

| Row field      | Source                                                                          |
| -------------- | ------------------------------------------------------------------------------- |
| `kind`         | `execute_tool` → `tool`; `invoke_agent`, `create_agent`, `invoke_workflow` → `agent`; any other operation name or a request model → `generation`. Other spans are not stored as calls. |
| `model`        | `gen_ai.response.model`, else `gen_ai.request.model`                            |
| tokens         | input, output, and `cache_read` as cached tokens                                |
| `userId`       | `user.id`, else `enduser.id`                                                    |
| `sessionId`    | `gen_ai.conversation.id`, else `session.id`                                     |
| `feature`      | `benemetrics.feature`, else `gen_ai.workflow.name`, else `gen_ai.agent.name`    |
| `release`      | resource `service.version`                                                      |
| `environment`  | resource `deployment.environment.name`, else `deployment.environment`           |
| `flags`        | `feature_flag.evaluation` events on the span and its ancestors; nearest wins    |

The same spans still become transactions, so errors, traces and the usual
performance metrics keep working; the call row is an extra projection.

## Prompt content

`aiConfig.contentMode` decides what is stored in `input` and `output`:

- `off` (default): nothing. Tokens, cost and timing are still stored.
- `redacted`: content with every `redactions` pattern replaced by `[redacted]`.
  Patterns are linear-time regular expressions, validated on save (400).
- `full`: content as sent.

Content is cut at 32,768 characters. For tool calls the content is the
arguments and the result. A failed call's status message follows the same mode,
because providers often echo the prompt in it; the `error.type` attribute is
always kept. Redaction runs at ingest, before anything is stored.

The prompt attributes (`gen_ai.input.messages`, `gen_ai.output.messages`,
`gen_ai.system_instructions`, tool arguments and results, and the older
`gen_ai.prompt` / `gen_ai.completion`) are also removed from the spans an AI
app turns into transactions, so they never reach the events table whatever the
mode. Token counts are stored as whole, non-negative numbers; anything else
counts as 0.

## Cost

There is no built-in price list. Cost is computed at ingest from the app's own
`prices` (USD per million tokens): a call is priced by the longest listed model
name its model starts with. A call to an unlisted model, or without tokens, has
a `null` cost, which the pages show as `—` and which counts as nothing in
totals. Cached tokens are priced at the input rate. Changing prices does not
reprice stored calls.

## Storage

Calls live in `benemetrics_llm_calls` (ClickHouse, ReplacingMergeTree on
project, app, start time, trace and span), fed from NATS `benemetrics.llm.calls`
like the other sources. The store follows the events retention and is purged
with its app or project. A redelivered span replaces its own row.

## API

All require read access to the app. A `limit` is 1 to 100; a trace read returns at most 200 calls.

| Route                              | Returns                                                                      |
| ---------------------------------- | ---------------------------------------------------------------------------- |
| `GET /llm/calls`                   | `{data, nextCursor}`: calls without content, newest first, filterable by model, user, feature, release, environment, kind, status and time |
| `GET /llm/usage`                   | `{data}`: calls, tokens in/out/cached, cost and latency, grouped by `none`, `model`, `user`, `feature`, `release` or `environment` |
| `GET /llm/traces/:traceId`         | `{data}`: the first 200 calls of one trace with content; 404 when empty      |
| `PUT /api/apps/:appId/ai-config`   | Saves `aiConfig` (write access)                                              |

## The pages

- **LLM**: totals for the window, a usage table grouped by one dimension
  (clicking a row filters the list) and the calls list.
- **LLM trace**: the steps of one trace as a tree with tokens, cost, latency,
  flags and errors, and the content when it is stored.
- **LLM setup**: exporter snippets, content mode, redactions and prices.

## Not built yet

- The link from an error event to the LLM trace it happened in.
- Evals, replay, and flag-driven prompt or model comparison.
