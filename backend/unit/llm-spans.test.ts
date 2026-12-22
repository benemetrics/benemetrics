import { describe, expect, it, mock } from "bun:test";
import type { AiConfig } from "shared/apps";
import type { OtlpKeyValue, OtlpSpan } from "../protocol/otlp";
import {
  failureEvents,
  llmMetricSamples,
  mapLlmCalls,
  withoutLlmContent,
} from "../domain/llm-spans";

const priceOf = (provider: string, model: string) =>
  provider === "openai" && model.startsWith("gpt-4o")
    ? { inputPerMTok: 2.5, outputPerMTok: 10 }
    : undefined;

const config: AiConfig = { contentMode: "off", redactions: [] };

const str = (key: string, value: string): OtlpKeyValue => ({
  key,
  value: { stringValue: value },
});
const int = (key: string, value: number): OtlpKeyValue => ({
  key,
  value: { intValue: String(value) },
});

const span = (extra: Partial<OtlpSpan> = {}): OtlpSpan => ({
  traceId: "a".repeat(32),
  spanId: "b".repeat(16),
  name: "chat gpt-4o",
  kind: 3,
  startTimeUnixNano: "1700000000000000000",
  endTimeUnixNano: "1700000001500000000",
  status: { code: 1 },
  attributes: [
    str("gen_ai.operation.name", "chat"),
    str("gen_ai.provider.name", "openai"),
    str("gen_ai.request.model", "gpt-4o"),
    str("gen_ai.response.model", "gpt-4o-2024-08-06"),
    int("gen_ai.usage.input_tokens", 1000),
    int("gen_ai.usage.output_tokens", 200),
    int("gen_ai.usage.cache_read.input_tokens", 400),
  ],
  ...extra,
});

const map = (
  spans: OtlpSpan[],
  overrides: Partial<AiConfig> = {},
  resource: OtlpKeyValue[] = [],
) =>
  mapLlmCalls(
    {
      resourceSpans: [
        { resource: { attributes: resource }, scopeSpans: [{ spans }] },
      ],
    },
    { ...config, ...overrides },
    priceOf,
  );

describe("mapLlmCalls", () => {
  it("reads the reasoning tokens, the finish reason and the source of a call, the source from service.name, and counts only whole, non-negative tokens", () => {
    {
      const [row] = map(
        [
          span({
            attributes: [
              str("gen_ai.operation.name", "chat"),
              int("gen_ai.usage.reasoning.output_tokens", 150),
              {
                key: "gen_ai.response.finish_reasons",
                value: {
                  arrayValue: { values: [{ stringValue: "length" }, { stringValue: "stop" }] },
                },
              },
              str("benemetrics.source", "checkout"),
            ],
          }),
        ],
        {},
        [str("service.name", "ignored")],
      );
      expect(row).toMatchObject({
        reasoningTokens: 150,
        finishReason: "length",
        source: "checkout",
      });
    }
    {
      mock.clearAllMocks();
      const [row] = map(
        [
          span({
            attributes: [
              str("gen_ai.operation.name", "chat"),
              str("gen_ai.response.finish_reasons", "stop"),
            ],
          }),
        ],
        {},
        [str("service.name", "billing")],
      );
      expect(row).toMatchObject({ source: "billing", finishReason: "stop", reasoningTokens: 0 });
    }
    {
      mock.clearAllMocks();
      const [row] = map([
        span({
          attributes: [
            str("gen_ai.operation.name", "chat"),
            int("gen_ai.usage.input_tokens", -5),
            { key: "gen_ai.usage.output_tokens", value: { doubleValue: 1.5 } },
            {
              key: "gen_ai.usage.cache_read.input_tokens",
              value: { doubleValue: NaN },
            },
          ],
        }),
      ]);
      expect([row!.inputTokens, row!.outputTokens, row!.cachedTokens]).toEqual([
        0, 1, 0,
      ]);
    }
  });

  it("prices the cached tokens at the cache-read price when the catalog lists one, never above the input count", () => {
    const priceWithCache = () => ({
      inputPerMTok: 2.5,
      outputPerMTok: 10,
      cacheReadPerMTok: 1.25,
    });
    const cost = (cached: number) =>
      mapLlmCalls(
        {
          resourceSpans: [
            {
              scopeSpans: [
                {
                  spans: [
                    span({
                      attributes: [
                        str("gen_ai.operation.name", "chat"),
                        str("gen_ai.provider.name", "openai"),
                        str("gen_ai.request.model", "gpt-4o"),
                        int("gen_ai.usage.input_tokens", 1000),
                        int("gen_ai.usage.output_tokens", 200),
                        int("gen_ai.usage.cache_read.input_tokens", cached),
                      ],
                    }),
                  ],
                },
              ],
            },
          ],
        },
        config,
        priceWithCache,
      )[0]!.costUsd;
    expect(cost(400)).toBeCloseTo(0.004, 10);
    expect(cost(0)).toBeCloseTo(0.0045, 10);
    expect(cost(5000)).toBeCloseTo((1000 * 1.25 + 2000) / 1e6, 10);
  });

  it("keeps a failure message under the content mode", () => {
    const failing = span({
      status: { code: 2, message: "bad prompt: jane@example.com" },
    });
    expect(map([failing])[0]!.errorType).toBe("");
    expect(
      map([failing], {
        contentMode: "redacted",
        redactions: ["[a-z]+@[a-z.]+"],
      })[0]!.errorType,
    ).toBe("bad prompt: [redacted]");
    expect(map([failing], { contentMode: "full" })[0]!.errorType).toBe(
      "bad prompt: jane@example.com",
    );
  });

  it("maps a chat span onto a generation row, skips spans that are not model, tool or agent calls, and reads the older names for provider and token counts", () => {
    {
      const [row] = map([span()], {}, [
        str("service.version", "1.4.0"),
        str("deployment.environment.name", "production"),
      ]);
      expect(row).toEqual({
        traceId: "a".repeat(32),
        spanId: "b".repeat(16),
        parentSpanId: "",
        kind: "generation",
        name: "chat gpt-4o",
        model: "gpt-4o-2024-08-06",
        provider: "openai",
        inputTokens: 1000,
        outputTokens: 200,
        cachedTokens: 400,
        reasoningTokens: 0,
        costUsd: 0.0045,
        latencyMs: 1500,
        status: "ok",
        errorType: "",
        userId: "",
        sessionId: "",
        release: "1.4.0",
        environment: "production",
        feature: "",
        source: "",
        finishReason: "",
        flags: {},
        input: "",
        output: "",
        startedAt: "2023-11-14T22:13:20.000Z",
      });
    }
    {
      mock.clearAllMocks();
      expect(map([span({ attributes: [str("http.method", "GET")] })])).toEqual(
        [],
      );
    }
    {
      mock.clearAllMocks();
      const [row] = map([
        span({
          attributes: [
            str("gen_ai.request.model", "gpt-4"),
            str("gen_ai.system", "openai"),
            int("gen_ai.usage.prompt_tokens", 7),
            int("gen_ai.usage.completion_tokens", 3),
          ],
        }),
      ]);
      expect(row).toMatchObject({
        kind: "generation",
        provider: "openai",
        model: "gpt-4",
        inputTokens: 7,
        outputTokens: 3,
      });
    }
  });

  it("takes user, session and feature from the span, tool and agent kinds from the operation", () => {
    const rows = map([
      span({
        spanId: "1".repeat(16),
        attributes: [
          str("gen_ai.operation.name", "invoke_agent"),
          str("gen_ai.agent.name", "support"),
          str("user.id", "u-1"),
          str("gen_ai.conversation.id", "c-1"),
          str("benemetrics.feature", "chat-assist"),
        ],
      }),
      span({
        spanId: "2".repeat(16),
        parentSpanId: "1".repeat(16),
        name: "execute_tool search",
        attributes: [
          str("gen_ai.operation.name", "execute_tool"),
          str("gen_ai.tool.name", "search"),
        ],
      }),
    ]);
    expect(rows[0]).toMatchObject({
      kind: "agent",
      userId: "u-1",
      sessionId: "c-1",
      feature: "chat-assist",
    });
    expect(rows[1]).toMatchObject({
      kind: "tool",
      name: "search",
      parentSpanId: "1".repeat(16),
    });
  });

  it("falls back to the workflow and agent names for the feature", () => {
    const [row] = map([
      span({
        attributes: [
          str("gen_ai.request.model", "m"),
          str("gen_ai.agent.name", "support"),
        ],
      }),
    ]);
    expect(row!.feature).toBe("support");
  });

  it("marks an errored span with its type", () => {
    const [row] = map([
      span({
        status: { code: 2, message: "boom" },
        attributes: [
          str("gen_ai.request.model", "m"),
          str("error.type", "rate_limit"),
        ],
      }),
    ]);
    expect(row).toMatchObject({ status: "error", errorType: "rate_limit" });
    const [bare] = map(
      [
        span({
          status: { code: 2, message: "boom" },
          attributes: [str("gen_ai.request.model", "m")],
        }),
      ],
      { contentMode: "full" },
    );
    expect(bare!.errorType).toBe("boom");
  });

  it("places a span without a start time at the moment it is received, and never gives it a negative latency", () => {
    const before = Date.now();
    const [unset, zero, backwards] = map([
      span({ startTimeUnixNano: undefined, endTimeUnixNano: undefined }),
      span({ startTimeUnixNano: "0", endTimeUnixNano: "0" }),
      span({ startTimeUnixNano: "1700000002000000000", endTimeUnixNano: "1700000001000000000" }),
    ]);
    for (const call of [unset!, zero!]) {
      expect(Date.parse(call.startedAt)).toBeGreaterThanOrEqual(before);
      expect(call.latencyMs).toBe(0);
    }
    expect(backwards!.latencyMs).toBe(0);
  });

  it("bounds what a hostile exporter controls: identity fields, flag count, token counts and an unrepresentable time", () => {
    const long = "x".repeat(5000);
    const flagEvents = Array.from({ length: 50 }, (_, i) => ({
      name: "feature_flag.evaluation",
      attributes: [str("feature_flag.key", `f${i}`), str("feature_flag.result.variant", "on")],
    }));
    const [call] = map(
      [
        span({
          startTimeUnixNano: "99999999999999999999999",
          events: flagEvents,
          attributes: [
            str("gen_ai.operation.name", "chat"),
            str("gen_ai.provider.name", long),
            str("gen_ai.request.model", long),
            str("error.type", long),
            str("user.id", long),
            str("benemetrics.feature", long),
            { key: "gen_ai.usage.input_tokens", value: { intValue: "99999999999999999999" } },
          ],
        }),
      ],
      {},
      [str("service.version", long), str("deployment.environment", long), str("service.name", long)],
    );
    for (const field of ["model", "provider", "errorType", "userId", "feature", "release", "environment", "source"] as const)
      expect(call![field].length).toBeLessThanOrEqual(200);
    expect(Object.keys(call!.flags)).toHaveLength(20);
    expect(call!.inputTokens).toBe(1e12);
    expect(Date.parse(call!.startedAt)).toBeGreaterThan(Date.now() - 60_000);
  });

  it("skips a span that has no trace or span id, which no call could be addressed by", () => {
    expect(map([span({ spanId: undefined }), span({ traceId: undefined }), span()])).toHaveLength(1);
  });

  describe("content", () => {
    const withContent = span({
      attributes: [
        str("gen_ai.request.model", "m"),
        str("gen_ai.input.messages", "card 4111111111111111 please"),
        {
          key: "gen_ai.output.messages",
          value: {
            arrayValue: {
              values: [
                {
                  kvlistValue: {
                    values: [
                      { key: "role", value: { stringValue: "assistant" } },
                    ],
                  },
                },
              ],
            },
          },
        },
      ],
    });

    it("stores no content while the app keeps it off, as sent in full mode with structured values as JSON, redacted before anything is stored, truncated, and keeps a tool's arguments and result as its input and output", () => {
      {
        expect(map([withContent])[0]).toMatchObject({ input: "", output: "" });
      }
      {
        mock.clearAllMocks();
        expect(map([withContent], { contentMode: "full" })[0]).toMatchObject({
          input: "card 4111111111111111 please",
          output: '[{"role":"assistant"}]',
        });
      }
      {
        mock.clearAllMocks();
        expect(
          map([withContent], {
            contentMode: "redacted",
            redactions: ["\\d{16}"],
          })[0]!.input,
        ).toBe("card [redacted] please");
      }
      {
        mock.clearAllMocks();
        const big = span({
          attributes: [
            str("gen_ai.request.model", "m"),
            str("gen_ai.input.messages", "x".repeat(40_000)),
          ],
        });
        expect(map([big], { contentMode: "full" })[0]!.input).toHaveLength(32768);
      }
      {
        mock.clearAllMocks();
        const [row] = map(
          [
            span({
              attributes: [
                str("gen_ai.operation.name", "execute_tool"),
                str("gen_ai.tool.name", "search"),
                str("gen_ai.tool.call.arguments", '{"q":"a"}'),
                str("gen_ai.tool.call.result", "found"),
              ],
            }),
          ],
          { contentMode: "full" },
        );
        expect(row).toMatchObject({ input: '{"q":"a"}', output: "found" });
      }
    });
  });

  describe("cost", () => {
    const gateway = span({
      attributes: [
        str("gen_ai.provider.name", "my-gateway"),
        str("gen_ai.request.model", "gpt-4o"),
        int("gen_ai.usage.input_tokens", 1000),
        int("gen_ai.usage.output_tokens", 200),
      ],
    });

    it("prices a call with the price the table gives for its provider and model, and is null, never zero, for one it does not know or a call with no tokens", () => {
      expect(map([span()])[0]!.costUsd).toBeCloseTo(
        (1000 * 2.5 + 200 * 10) / 1e6,
        10,
      );
      expect(map([gateway])[0]!.costUsd).toBeNull();
      const noTokens = span({
        attributes: [
          str("gen_ai.provider.name", "openai"),
          str("gen_ai.request.model", "gpt-4o"),
        ],
      });
      expect(map([noTokens])[0]!.costUsd).toBeNull();
    });
  });

  describe("flags", () => {
    const evaluation = (
      key: string,
      variant: string,
      old = false,
    ): OtlpSpan["events"] => [
      {
        name: "feature_flag.evaluation",
        attributes: [
          str("feature_flag.key", key),
          str(
            old ? "feature_flag.variant" : "feature_flag.result.variant",
            variant,
          ),
        ],
      },
    ];

    it("reads the arm from the span's own events, either variant name, inheriting the ancestors' with the nearest winning, and ignores other events", () => {
      expect(
        map([span({ events: evaluation("new-prompt", "b") })])[0]!.flags,
      ).toEqual({ "new-prompt": "b" });
      expect(
        map([span({ events: evaluation("new-prompt", "a", true) })])[0]!.flags,
      ).toEqual({ "new-prompt": "a" });
      const [, , call] = map([
        span({
          spanId: "1".repeat(16),
          attributes: [str("gen_ai.operation.name", "invoke_agent")],
          events: [...evaluation("x", "root")!, ...evaluation("y", "root")!],
        }),
        span({
          spanId: "2".repeat(16),
          parentSpanId: "1".repeat(16),
          attributes: [str("gen_ai.operation.name", "invoke_agent")],
          events: evaluation("x", "middle"),
        }),
        span({ spanId: "3".repeat(16), parentSpanId: "2".repeat(16) }),
      ]);
      expect(call!.flags).toEqual({ x: "middle", y: "root" });
      expect(
        map([span({ events: [{ name: "exception", attributes: [] }] })])[0]!
          .flags,
      ).toEqual({});
    });
  });
});

describe("llmMetricSamples", () => {
  it("stamps each sample with the start of its call, so a retried export keeps one sample", () => {
    const [call] = map([span()]);
    const samples = llmMetricSamples([call!], { projectId: "p", appId: "a", receivedAt: "2030-01-01T00:00:00.000Z" });
    expect(samples.length).toBeGreaterThan(0);
    for (const sample of samples) expect(sample.receivedAt).toBe(call!.startedAt);
  });
});

describe("withoutLlmContent", () => {
  const keysOf = (attributes: OtlpKeyValue[] | undefined) =>
    (attributes ?? []).map(({ key }) => key);

  it("drops prompt text from span attributes, indexed attributes and span events", () => {
    const [resource] = withoutLlmContent({
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: [
                span({
                  attributes: [
                    str("gen_ai.operation.name", "chat"),
                    str("gen_ai.input.messages", "secret"),
                    str("gen_ai.prompt.0.content", "secret"),
                    str("gen_ai.completion.0.content", "secret"),
                  ],
                  events: [
                    {
                      name: "gen_ai.client.inference.operation.details",
                      attributes: [
                        str("gen_ai.output.messages", "secret"),
                        str("gen_ai.response.model", "gpt-4o"),
                      ],
                    },
                  ],
                }),
              ],
            },
          ],
        },
      ],
    }, "full").resourceSpans;
    const [kept] = resource!.scopeSpans[0]!.spans;
    expect(keysOf(kept!.attributes)).toEqual(["gen_ai.operation.name"]);
    expect(keysOf(kept!.events?.[0]?.attributes)).toEqual(["gen_ai.response.model"]);
  });
});

describe("withoutLlmContent, for any instrumentation", () => {
  it("keeps only the known non-content attributes when the content mode is off, so prompts under other names never become tags", () => {
    const request = {
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: [
                span({
                  attributes: [
                    str("gen_ai.operation.name", "chat"),
                    int("gen_ai.usage.input_tokens", 5),
                    str("benemetrics.feature", "support"),
                    str("user.id", "u1"),
                    str("error.type", "Timeout"),
                    str("input.value", "secret"),
                    str("output.value", "secret"),
                    str("llm.input_messages.0.message.content", "secret"),
                    str("traceloop.entity.input", "secret"),
                    str("langfuse.observation.input", "secret"),
                    str("gen_ai.tool.definitions", "secret"),
                    str("http.url", "https://x/?q=secret"),
                  ],
                }),
              ],
            },
          ],
        },
      ],
    };
    const keys = (mode: "off" | "redacted" | "full") =>
      (withoutLlmContent(request, mode).resourceSpans[0]!.scopeSpans[0]!.spans[0]!.attributes ?? []).map(({ key }) => key);
    expect(keys("off")).toEqual([
      "gen_ai.operation.name",
      "gen_ai.usage.input_tokens",
      "benemetrics.feature",
      "user.id",
      "error.type",
    ]);
    for (const mode of ["redacted", "full"] as const)
      expect(keys(mode)).toEqual([
        "gen_ai.operation.name",
        "gen_ai.usage.input_tokens",
        "benemetrics.feature",
        "user.id",
        "error.type",
        "input.value",
        "output.value",
        "llm.input_messages.0.message.content",
        "traceloop.entity.input",
        "langfuse.observation.input",
        "http.url",
      ]);
  });
});

describe("failureEvents", () => {
  const events = (spans: OtlpSpan[], resource: OtlpKeyValue[] = []) =>
    failureEvents({
      resourceSpans: [
        { resource: { attributes: resource }, scopeSpans: [{ spans }] },
      ],
    });
  const failed = (extra: Partial<OtlpSpan> = {}) =>
    span({ status: { code: 2 }, ...extra });
  const withError = (type: string) =>
    failed({
      attributes: [
        str("gen_ai.operation.name", "chat"),
        str("gen_ai.request.model", "gpt-4o"),
        str("error.type", type),
      ],
    });

  it("is an error event grouped by span name and error type", () => {
    expect(
      events(
        [withError("RateLimitError")],
        [str("service.version", "2.0.0"), str("deployment.environment", "prod")],
      ),
    ).toMatchObject([
      {
        level: "error",
        release: "2.0.0",
        environment: "prod",
        exception: {
          values: [{ type: "RateLimitError", value: "chat gpt-4o failed" }],
        },
        fingerprint: ["chat gpt-4o", "RateLimitError"],
        tags: { model: "gpt-4o" },
        contexts: {
          trace: { trace_id: "a".repeat(32), span_id: "b".repeat(16) },
        },
      },
    ]);
  });

  it("covers every kind of span that failed, not only model calls, and a span that recorded an exception without an error status, and skips one that worked", () => {
    const agent = failed({
      name: "invoke_agent support",
      attributes: [str("gen_ai.operation.name", "invoke_agent")],
    });
    const plain = failed({ name: "GET /health", attributes: [] });
    expect(
      events([agent, plain]).map((event) => event.exception),
    ).toEqual([
      { values: [{ type: "SpanFailed", value: "invoke_agent support failed" }] },
      { values: [{ type: "SpanFailed", value: "GET /health failed" }] },
    ]);
    const [recorded] = events([
      span({
        events: [
          {
            name: "exception",
            attributes: [str("exception.type", "TimeoutError")],
          },
        ],
      }),
    ]);
    expect(recorded!.exception).toEqual({
      values: [{ type: "TimeoutError", value: "chat gpt-4o failed" }],
    });
    expect(events([span()])).toEqual([]);
  });

  it("keeps the same event id for the same span, so a retry stores one event", () => {
    const [first] = events([failed()]);
    expect(first!.event_id).toBe(events([failed()])[0]!.event_id);
    expect(first!.event_id).toMatch(/^[0-9a-f]{32}$/);
  });
});
