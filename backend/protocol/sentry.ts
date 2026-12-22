import { type, type Traversal } from "arktype";

// The payloads of the envelope items the backend reads, checked once where an
// envelope or event enters (`parseEnvelope`, `/store/`, the log routes). Each
// schema declares only what ingestion reads: other keys pass through and are
// stored as sent (`onUndeclaredKey("ignore")` overrides the app-wide
// "delete"). A field an SDK may send as `null` accepts it.

const notArray = (value: object, ctx: Traversal) =>
  !Array.isArray(value) || ctx.mustBe("an object");

export const sentryEvent = type({
  "event_id?": "unknown",
  "message?": "string | null",
  "level?": "string | null",
  "culprit?": "string | null",
  "release?": "string | null",
  "environment?": "string | null",
  "transaction?": "string | null",
  "status?": "string | null",
  "fingerprint?": "unknown[]",
  "start_timestamp?": "number | string",
  "timestamp?": "number | string",
  "measurements?": "Record<string, unknown>",
  "tags?": "object",
  "user?": type("string").or({
    "id?": "unknown",
    "email?": "unknown",
    "username?": "unknown",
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

/** The event as sent, or why it is not one: the schema's own output drops the keys it does not declare. */
export const checkEvent = (value: unknown) => {
  const checked = sentryEvent(value);
  return checked instanceof type.errors ? checked : (value as SentryEvent);
};

export const sentrySession = type({
  "sid?": "string | null",
  "init?": "boolean | null",
  "status?": "string | null",
  "attrs?": { "release?": "unknown" },
}).onUndeclaredKey("ignore").narrow(notArray);

export const sentrySessions = type({
  "attrs?": { "release?": "unknown" },
  "aggregates?": type({
    "exited?": "number | string",
    "errored?": "number | string",
    "abnormal?": "number | string",
    "crashed?": "number | string",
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
  "span_id?": "unknown",
  "version?": "unknown",
  "items?": spanV2.array(),
}).onUndeclaredKey("ignore").narrow(notArray);

export const sentryCheckIn = type({ "check_in_id?": "unknown" })
  .onUndeclaredKey("ignore")
  .narrow(notArray);

export const sentryReplayEvent = type({ "replay_id?": "string | null" })
  .onUndeclaredKey("ignore")
  .narrow(notArray);

// Other keys are stored as sent, so a payload built by a converter may carry them.
export type SentryEvent = typeof sentryEvent.infer & Record<string, unknown>;
export type SpanV2 = NonNullable<typeof sentrySpan.infer["items"]>[number];
export type SentrySession = typeof sentrySession.infer;
export type SentrySessions = typeof sentrySessions.infer;
export type SentrySpan = typeof sentrySpan.infer;
export type SentryCheckIn = typeof sentryCheckIn.infer;
export type SentryReplayEvent = typeof sentryReplayEvent.infer;
