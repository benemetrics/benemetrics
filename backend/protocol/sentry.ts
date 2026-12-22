import { type, type Traversal } from "arktype";

const notArray = (value: object, ctx: Traversal) =>
  !Array.isArray(value) || ctx.mustBe("an object");

export const id = type("1 <= string <= 64");

export const sentryEnvelopeHeader = type({ "event_id?": id })
  .onUndeclaredKey("ignore")
  .narrow(notArray);

export const sentryEvent = type({
  "event_id?": id,
  "message?": "string | null",
  "level?": "string | null",
  "culprit?": "string | null",
  "release?": "string | null",
  "environment?": "string | null",
  "transaction?": "string | null",
  "status?": "string | null",
  "fingerprint?": "string[]",
  "start_timestamp?": "number | string",
  "timestamp?": "number | string",
  "measurements?": "Record<string, unknown>",
  "tags?": "Record<string, unknown>",
  "user?": type("string").or({
    "id?": "string | number | null",
    "email?": "string | null",
    "username?": "string | null",
  }),
  "exception?": {
    "values?": type({
      "type?": "string | null",
      "value?": "string | null",
      "stacktrace?": {
        "frames?": type({
          "filename?": "string | null",
          "function?": "string | null",
          "lineno?": "number | null",
          "in_app?": "boolean | null",
        }).array(),
      },
    }).array(),
  },
  "contexts?": {
    "replay?": { "replay_id?": "string | null" },
    "trace?": {
      "trace_id?": "string | null",
      "span_id?": "string | null",
      "parent_span_id?": "string | null",
      "op?": "string | null",
      "status?": "string | null",
      "measurements?": "Record<string, unknown>",
      "data?": "Record<string, unknown>",
    },
  },
}).onUndeclaredKey("ignore").narrow(notArray);

export const sentrySession = type({
  "sid?": "string | null",
  "init?": "boolean | null",
  "status?": "string | null",
  "attrs?": { "release?": "string | null" },
}).onUndeclaredKey("ignore").narrow(notArray);

export const sentrySessions = type({
  "attrs?": { "release?": "string | null" },
  "aggregates?": type({
    "exited?": "number",
    "errored?": "number",
    "abnormal?": "number",
    "crashed?": "number",
  }).array(),
}).onUndeclaredKey("ignore").narrow(notArray);

const spanV2 = type({
  "span_id?": "string | null",
  "parent_span_id?": "string | null",
  "trace_id?": "string | null",
  "name?": "string | null",
  "op?": "string | null",
  "status?": "string | null",
  "start_timestamp?": "number",
  "end_timestamp?": "number",
  "is_segment?": "boolean | null",
  "attributes?": "Record<string, unknown>",
  "measurements?": "Record<string, unknown>",
});

export const sentrySpan = type({
  "span_id?": id,
  "version?": "unknown",
  "items?": spanV2.array(),
}).onUndeclaredKey("ignore").narrow(notArray);

export const sentryCheckIn = type({ "check_in_id?": id })
  .onUndeclaredKey("ignore")
  .narrow(notArray);

export const sentryReplayEvent = type({ "replay_id?": "string | null" })
  .onUndeclaredKey("ignore")
  .narrow(notArray);

export type SentryEvent = typeof sentryEvent.infer & Record<string, unknown>;
export type SpanV2 = NonNullable<typeof sentrySpan.infer["items"]>[number];
export type SentrySession = typeof sentrySession.infer;
export type SentrySessions = typeof sentrySessions.infer;
export type SentrySpan = typeof sentrySpan.infer;
export type SentryCheckIn = typeof sentryCheckIn.infer;
export type SentryReplayEvent = typeof sentryReplayEvent.infer;
