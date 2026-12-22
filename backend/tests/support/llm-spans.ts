import {
  ADMIN_HEADERS,
  handleFetch,
  TEST_ORIGIN,
  type TestApp,
} from "../test-helpers";

export const hex = (length: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(length)))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, length);

export const str = (key: string, stringValue: string) => ({
  key,
  value: { stringValue },
});

export const llmSpan = (
  options: {
    startMs: number;
    latencyMs?: number;
    failed?: boolean;
    traceId?: string;
    spanId?: string;
    events?: unknown[];
  },
) => ({
  traceId: options.traceId ?? hex(32),
  spanId: options.spanId ?? hex(16),
  name: "chat gpt-4o",
  kind: 3,
  startTimeUnixNano: String(BigInt(options.startMs) * 1_000_000n),
  endTimeUnixNano: String(
    (BigInt(options.startMs) + BigInt(options.latencyMs ?? 100)) * 1_000_000n,
  ),
  status: options.failed ? { code: 2, message: "failed" } : { code: 1 },
  events: options.events ?? [],
  attributes: [
    str("gen_ai.operation.name", "chat"),
    str("gen_ai.provider.name", "openai"),
    str("gen_ai.request.model", "gpt-4o"),
    { key: "gen_ai.usage.input_tokens", value: { intValue: "10" } },
    { key: "gen_ai.usage.output_tokens", value: { intValue: "5" } },
    ...(options.failed ? [str("error.type", "RateLimitError")] : []),
  ],
});

export const postTrace = (
  app: TestApp,
  spans: unknown[],
  resource: ReturnType<typeof str>[] = [],
) =>
  handleFetch(
    `${TEST_ORIGIN}/api/1/otlp/v1/traces?sentry_key=${app.publicKey}`,
    {
      method: "POST",
      body: JSON.stringify({
        resourceSpans: [
          { resource: { attributes: resource }, scopeSpans: [{ spans }] },
        ],
      }),
    },
  );

export const readApp = async <T>(app: TestApp, path: string) =>
  (await (
    await handleFetch(`${TEST_ORIGIN}/api/apps/${app.appId}${path}`, {
      headers: ADMIN_HEADERS,
    })
  ).json()) as T;
