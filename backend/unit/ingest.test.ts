import {
  afterEach, describe, expect, it,
  spyOn, mock,
} from "bun:test";
import { appDAO } from "db/dao/apps";
import type { AiConfig, Platform } from "shared/apps";
import { platforms } from "shared/origin";
import { events, metrics, TOPICS } from "../nats";
import { catalog } from "../models-dev";
import { ingest as ingestApp } from "../ingest";
import type { BenemetricsEventMessage } from "../protocol/events";
import * as objectStoreModule from "../object-store";
import * as sourceMaps from "../source-maps";
import { ingest as ingestEnvelope } from "../domain/ingest";
import { replayObjectPrefix } from "../domain/replays";
import { NatsPayloadTooLargeError, NatsPublishError } from "../nats-bucket";
import { len, fixed64, keyValue, stringValue } from "./otlp-wire";

const projectId = "0190f5a0-0000-7000-8000-000000000001";
const appId = "0190f5a0-0000-7000-8000-00000000000a";
const publicKey = "0".repeat(32);

/** An app behind the key (a service app by default), with the NATS pushes captured. */
function sdkApp(
  platform: Platform = "service",
  aiConfig: AiConfig | null = null,
) {
  spyOn(appDAO, "findByPublicKey").mockResolvedValue({
    id: appId,
    projectId,
    platform,
    allowedOrigins: [],
    publicKey,
    logConfig: null,
    aiConfig,
  });
  spyOn(catalog, "prices").mockReturnValue((provider, model) =>
    provider === "openai" && model === "gpt-4o"
      ? { inputPerMTok: 2.5, outputPerMTok: 10 }
      : undefined,
  );
  const pushed = spyOn(events, "push").mockReturnValue(undefined as never);
  const samples = spyOn(metrics, "push").mockReturnValue(undefined as never);
  return { pushed, samples };
}

const ingest = (path: string, body: string, key = `sentry_key=${publicKey}`) =>
  ingestApp.handle(
    new Request(`http://unit/api/1/${path}?${key}`, { method: "POST", body }),
  );

/** The messages pushed to the events subject, parsed. */
const stored = (pushed: ReturnType<typeof sdkApp>["pushed"]) =>
  pushed.mock.calls
    .filter(([subject]) => subject === `${TOPICS.EVENTS}.${projectId}.${appId}`)
    .map(([, message]) => message as BenemetricsEventMessage);

describe("ingest input", () => {
  it("waits for event, live and metric acknowledgements before answering", async () => {
    const { pushed, samples } = sdkApp();
    const eventAck = Promise.withResolvers<void>();
    const liveAck = Promise.withResolvers<void>();
    const metricAck = Promise.withResolvers<void>();
    pushed.mockImplementation(
      (subject) =>
        (subject.startsWith(TOPICS.LIVE)
          ? liveAck.promise
          : eventAck.promise) as never,
    );
    samples.mockReturnValue(metricAck.promise as never);
    let completed = false;
    const response = ingest("store/", '{"message":"test"}').then((value) => {
      completed = true;
      return value;
    });
    await Bun.sleep(10);
    expect(pushed).toHaveBeenCalledTimes(2);
    expect(samples).toHaveBeenCalled();
    expect(completed).toBe(false);
    eventAck.resolve();
    liveAck.resolve();
    await Bun.sleep(0);
    expect(completed).toBe(false);
    metricAck.resolve();
    expect((await response).status).toBe(200);
  });

  it("returns 503 when a batch publish fails, publishes nothing when a later event of the envelope cannot be processed, returns 413 when a telemetry row exceeds the broker limit, and keeps generated IDs stable on envelope retries", async () => {
    {
      const { pushed } = sdkApp();
      pushed.mockImplementation(
        (subject) =>
          (subject.startsWith(TOPICS.EVENTS)
            ? Promise.reject(new NatsPublishError(new Error("down")))
            : Promise.resolve()) as never,
      );
      expect((await ingest("store/", '{"message":"test"}')).status).toBe(503);
    }
    {
      mock.clearAllMocks();
      const { pushed, samples } = sdkApp();
      const broken = {
        get event_id(): string {
          throw new Error("unreadable event");
        },
      };
      await expect(
        ingestEnvelope(
          { projectId, id: appId },
          {
            header: { event_id: "a".repeat(32) },
            items: [
              { header: { type: "event" }, payload: { message: "first" } },
              { header: { type: "event" }, payload: broken },
            ],
          } as never,
          "envelope",
        ),
      ).rejects.toThrow("unreadable event");
      expect(pushed).not.toHaveBeenCalled();
      expect(samples).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      const { pushed } = sdkApp();
      pushed.mockImplementation(
        () => Promise.reject(new NatsPayloadTooLargeError()) as never,
      );
      expect((await ingest("store/", '{"message":"test"}')).status).toBe(413);
    }
    {
      mock.clearAllMocks();
      const { pushed } = sdkApp();
      const body = (id: string) =>
        [
          JSON.stringify({ event_id: id }),
          '{"type":"event"}',
          '{"event_id":"first"}',
          '{"type":"event"}',
          "{}",
          '{"type":"transaction"}',
          "{}",
          '{"type":"event"}',
          '{"event_id":"explicit"}',
        ].join("\n");
      for (const id of ["envelope-a", "envelope-a", "envelope-b"])
        expect((await ingest("envelope/", body(id))).status).toBe(200);
      const ids = stored(pushed).map((message) => message.id);
      expect(ids.slice(0, 4)).toEqual(ids.slice(4, 8));
      expect(new Set(ids.slice(0, 4)).size).toBe(4);
      expect(ids[3]).toBe("explicit");
      expect(ids[1]).not.toBe(ids[9]);
    }
  });
  it("refuses a store body that is not a JSON object, an envelope that is empty or malformed (400) and a request without a known DSN key (401), and picks the app by the public key alone, whatever the path segment", async () => {
    {
      const { pushed } = sdkApp();
      for (const body of ["null", "[1]", "5", '"x"', "not json"])
        expect((await ingest("store/", body)).status).toBe(400);
      for (const body of [
        "",
        "not json\n{}",
        'null\n{"type":"event"}\n{}\n',
        '[1]\n{"type":"event"}\n{}\n',
      ])
        expect((await ingest("envelope/", body)).status).toBe(400);
      expect(pushed).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      spyOn(appDAO, "findByPublicKey").mockResolvedValue(undefined);
      for (const [path, key] of [
        ["store/", ""],
        ["store/", `sentry_key=${"f".repeat(32)}`],
        ["otlp/v1/traces", ""],
      ] as const)
        expect((await ingest(path, "{}", key)).status).toBe(401);
    }
    {
      mock.clearAllMocks();
      const { pushed } = sdkApp();
      for (const segment of [projectId, crypto.randomUUID(), "1"])
        expect(
          (
            await ingestApp.handle(
              new Request(
                `http://unit/api/${segment}/store/?sentry_key=${publicKey}`,
                { method: "POST", body: '{"message":"x"}' },
              ),
            )
          ).status,
        ).toBe(200);
      expect(stored(pushed)).toHaveLength(3);
    }
  });

  it("rejects span items whose payload is null or holds null spans, and rejects an event_id that is not 1 to 64 characters, answering a retry with the same id", async () => {
    {
      sdkApp();
      for (const payload of ["null", '{"version":2,"items":[null]}'])
        expect(
          (
            await ingest(
              "envelope/",
              `{"event_id":"a"}\n{"type":"span"}\n${payload}\n`,
            )
          ).status,
        ).toBe(400);
    }
    {
      mock.clearAllMocks();
      const { pushed } = sdkApp();
      for (const body of [
        `{"event_id":"${"a".repeat(65)}"}\n{"type":"event"}\n{}\n`,
        `{"event_id":5}\n{"type":"event"}\n{}\n`,
        `{"event_id":""}\n{"type":"event"}\n{}\n`,
        `{}\n{"type":"event"}\n{"event_id":"${"a".repeat(65)}"}\n`,
        `{}\n{"type":"check_in"}\n{"check_in_id":5}\n`,
        `{}\n{"type":"span"}\n{"span_id":""}\n`,
      ])
        expect((await ingest("envelope/", body)).status).toBe(400);
      const response = await ingest("envelope/", `{}\n{"type":"event"}\n{}\n`);
      expect(response.status).toBe(200);
      const { id: kept } = (await response.json()) as { id: string };
      expect(kept).toMatch(/^[0-9a-f-]{36}$/);
      expect(stored(pushed).at(-1)?.id).toBe(kept);
      const id = crypto.randomUUID();
      for (let attempt = 0; attempt < 2; attempt++)
        expect(
          await (
            await ingest(
              "envelope/",
              `{"event_id":"${id}"}\n{"type":"event"}\n{}`,
            )
          ).json(),
        ).toEqual({ id });
    }
  });
});

describe("Event payloads", () => {
  it("stores a /store/ event as sent, keys the schema does not declare included, and answers 400 for a payload that breaks it", async () => {
    const { pushed } = sdkApp();
    const event = {
      event_id: "e".repeat(32),
      extra: { k: 1 },
      exception: {
        values: [
          { type: "E", mechanism: 1, stacktrace: { frames: [{ filename: "a.js", colno: 5 }] } },
        ],
      },
    };
    expect((await ingest("store/", JSON.stringify(event))).status).toBe(200);
    const [item] = JSON.parse(stored(pushed).at(-1)!.envelopeItems);
    expect(item.payload).toEqual(event);
    expect((await ingest("store/", '{"level":42}')).status).toBe(400);
    expect((await ingest("store/", "[1]")).status).toBe(400);
  });
});

describe("Sentry events on every platform", () => {
  const event = JSON.stringify({
    event_id: "e".repeat(32),
    release: "1.2.3",
    environment: "prod",
    exception: { values: [{ type: "TypeError", value: "boom" }] },
  });

  it("raises an issue with its release and environment for an app of every platform, from a store call and an envelope", async () => {
    for (const platform of platforms) {
      const { pushed } = sdkApp(platform);
      pushed.mockClear();
      await ingest("store/", event);
      await ingest(
        "envelope/",
        `{"event_id":"${"f".repeat(32)}"}\n{"type":"event"}\n${event.replace("e".repeat(32), "f".repeat(32))}\n`,
      );
      const messages = stored(pushed);
      expect(messages).toHaveLength(2);
      for (const message of messages) {
        expect(message.release).toBe("1.2.3");
        expect(JSON.parse(message.issueEvents!)).toMatchObject([
          { title: "TypeError: boom", release: "1.2.3", environment: "prod" },
        ]);
      }
    }
  });
});

describe("ingest caps", () => {
  afterEach(() => {
    delete process.env.INGEST_MAX_ENVELOPE_ITEMS;
    delete process.env.INGEST_MAX_REPLAY_ITEMS;
    delete process.env.INGEST_MAX_OTLP_SPANS;
  });

  const envelope = (type: string, count: number) =>
    [
      JSON.stringify({ event_id: crypto.randomUUID() }),
      ...Array.from({ length: count }, () => `{"type":"${type}"}\n{}`),
    ].join("\n");

  it("caps the envelope items, replay envelopes at the replay cap, and the OTLP spans across traces and within one (413)", async () => {
    {
      sdkApp();
      process.env.INGEST_MAX_ENVELOPE_ITEMS = "2";
      process.env.INGEST_MAX_REPLAY_ITEMS = "3";

      for (const [type, count, status] of [
        ["event", 2, 200],
        ["event", 3, 413],
        ["replay_recording", 3, 200],
        ["replay_recording", 4, 413],
      ] as const)
        expect((await ingest("envelope/", envelope(type, count))).status).toBe(
          status,
        );
    }
    {
      mock.clearAllMocks();
      const { pushed } = sdkApp();
      process.env.INGEST_MAX_OTLP_SPANS = "1";
      for (const traces of [
        ["a", "b"],
        ["a", "a"],
      ]) {
        const spans = traces.map((traceId, i) => ({ traceId, spanId: `s${i}` }));
        expect(
          (
            await ingest(
              "otlp/v1/traces",
              JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans }] }] }),
            )
          ).status,
        ).toBe(413);
      }
      expect(pushed).not.toHaveBeenCalled();
    }
  });
});

describe("OTLP traces", () => {
  const hex = (length: number) =>
    Buffer.from(crypto.getRandomValues(new Uint8Array(length / 2))).toString(
      "hex",
    );

  it("stores each trace as a transaction message and its metric samples", async () => {
    const { pushed, samples } = sdkApp();
    const [rootId, childId, otherId] = [hex(16), hex(16), hex(16)];
    const traceId = hex(32);
    const span = (extra: Record<string, unknown>) => ({
      traceId,
      name: "GET /api/orders",
      kind: 2,
      startTimeUnixNano: "1700000000000000000",
      endTimeUnixNano: "1700000000150000000",
      ...extra,
    });

    const response = await ingest(
      "otlp/v1/traces",
      JSON.stringify({
        resourceSpans: [
          {
            resource: {
              attributes: [
                { key: "service.name", value: { stringValue: "checkout" } },
              ],
            },
            scopeSpans: [
              {
                spans: [
                  span({
                    spanId: rootId,
                    attributes: [
                      {
                        key: "sentry.measurement.custom",
                        value: { doubleValue: 7 },
                      },
                    ],
                  }),
                  span({ spanId: childId, parentSpanId: rootId }),
                  span({ spanId: otherId, traceId: hex(32) }),
                ],
              },
            ],
          },
        ],
      }),
    );

    expect(await response.json()).toEqual({ ids: [rootId, otherId] });
    const [message] = stored(pushed);
    expect(message).toMatchObject({
      id: rootId,
      projectId,
      appId,
      type: "envelope",
    });
    expect(JSON.parse(message!.envelopeItems)).toMatchObject([
      {
        header: { type: "transaction" },
        payload: {
          transaction: "GET /api/orders",
          trace_id: traceId,
          tags: { "service.name": "checkout" },
          spans: [{ span_id: childId }],
        },
      },
    ]);
    const rows = samples.mock.calls
      .filter(([subject]) => subject === TOPICS.METRICS)
      .flatMap(
        ([, batch]) =>
          batch as {
            eventId: string;
            metric: string;
            value: number;
            dimension: string;
          }[],
      )
      .filter(({ eventId }) => eventId === rootId);
    const byMetric = new Map(rows.map((row) => [row.metric, row]));
    expect(byMetric.get("event_count")).toMatchObject({
      value: 1,
      dimension: "GET /api/orders",
    });
    expect(byMetric.get("duration")?.value).toBeCloseTo(150, 3);
    expect(byMetric.get("custom")?.value).toBe(7);
  });

  const failedTrace = (type?: string) =>
    JSON.stringify({
      resourceSpans: [
        {
          resource: {
            attributes: [
              { key: "service.version", value: { stringValue: "2.0.0" } },
              {
                key: "deployment.environment",
                value: { stringValue: "prod" },
              },
            ],
          },
          scopeSpans: [
            {
              spans: [
                {
                  traceId: hex(32),
                  spanId: hex(16),
                  name: "GET /api/orders",
                  kind: 2,
                  startTimeUnixNano: "1700000000000000000",
                  endTimeUnixNano: "1700000000150000000",
                  status: { code: 2 },
                  attributes: type
                    ? [{ key: "error.type", value: { stringValue: type } }]
                    : [],
                },
              ],
            },
          ],
        },
      ],
    });

  it("raises an issue for a failed span of an app of every platform, none for a span that worked, and stores the release of the resource", async () => {
    for (const platform of platforms) {
      const { pushed } = sdkApp(platform);
      pushed.mockClear();
      await ingest("otlp/v1/traces", failedTrace("TimeoutError"));
      expect(
        stored(pushed).flatMap(({ issueEvents }) =>
          JSON.parse(issueEvents ?? "[]"),
        ),
      ).toMatchObject([
        {
          title: "TimeoutError: GET /api/orders failed",
          level: "error",
          type: "error",
          release: "2.0.0",
          environment: "prod",
        },
      ]);
    }
    const { pushed } = sdkApp();
    pushed.mockClear();
    await ingest(
      "otlp/v1/traces",
      failedTrace().replace('"status":{"code":2},', ""),
    );
    const messages = stored(pushed);
    expect(messages).toHaveLength(1);
    expect(messages[0]!.release).toBe("2.0.0");
    expect(JSON.parse(messages[0]!.issueEvents ?? "[]")).toEqual([]);
    expect(JSON.parse(messages[0]!.envelopeItems)[0].payload).toMatchObject({
      release: "2.0.0",
      environment: "prod",
    });
  });

  it("accepts an empty batch, and rejects a payload that is not OTLP/JSON (400)", async () => {
    const { pushed } = sdkApp();
    expect(
      await (await ingest("otlp/v1/traces", '{"resourceSpans":[]}')).json(),
    ).toEqual({ ids: [] });
    for (const body of ['{"foo":"bar"}', "0a120a08011200"])
      expect((await ingest("otlp/v1/traces", body)).status).toBe(400);
    expect(pushed).not.toHaveBeenCalled();
  });

  it("answers 400 for null resources, scopes and spans", async () => {
    for (const platform of ["service", "ai"] as const) {
      const { pushed } = sdkApp(platform);
      for (const body of [
        '{"resourceSpans":[null]}',
        '{"resourceSpans":[{"scopeSpans":[null]}]}',
        '{"resourceSpans":[{"scopeSpans":[{"spans":[null]}]}]}',
      ])
        expect((await ingest("otlp/v1/traces", body)).status).toBe(400);
      expect(pushed).not.toHaveBeenCalled();
    }
  });
});

describe("OTLP traces with fields that are not lists", () => {
  it("answers 400 for attributes or events that are not lists", async () => {
    for (const platform of ["service", "ai"] as const) {
      sdkApp(platform);
      for (const body of [
        '{"resourceSpans":[{"resource":{"attributes":{}},"scopeSpans":[]}]}',
        '{"resourceSpans":[{"scopeSpans":[{"spans":[{"traceId":"a","spanId":"b","attributes":{},"events":[null,{"attributes":1}]}]}]}]}',
        '{"resourceSpans":[{"scopeSpans":[{"spans":[{"traceId":"a","spanId":"b","events":1}]}]}]}',
      ])
        expect((await ingest("otlp/v1/traces", body)).status).toBe(400);
    }
  });
});

describe("OTLP metrics and logs that are not OTLP/JSON", () => {
  it("answers 400 with the field that is wrong", async () => {
    sdkApp();
    for (const [path, body] of [
      ["metrics", '{"resourceMetrics":[null]}'],
      ["metrics", '{"resourceMetrics":[{"scopeMetrics":[{"metrics":[{"name":1}]}]}]}'],
      ["logs", '{"resourceLogs":[{"scopeLogs":[{"logRecords":[{"severityNumber":"high"}]}]}]}'],
      ["logs", '{"resourceLogs":{}}'],
    ] as const)
      expect((await ingest(`otlp/v1/${path}`, body)).status).toBe(400);
    const response = await ingest("otlp/v1/logs", '{"resourceLogs":{}}');
    expect(((await response.json()) as { error: string }).error).toContain("resourceLogs");
  });
});

describe("log lines and item lengths", () => {
  it("keeps a log line whose id is too long under a fresh id, and reads an item whose length is not a number by its line", async () => {
    const { pushed } = sdkApp();
    spyOn(appDAO, "findByPublicKey").mockResolvedValue({
      id: appId,
      projectId,
      platform: "service",
      allowedOrigins: [],
      publicKey,
      logConfig: {
        format: "json",
        regex: "",
        mappings: [
          { target: "message", kind: "field", source: "msg" },
          { target: "event_id", kind: "field", source: "id" },
        ],
        unmapped: "drop",
        version: 1,
      },
      aiConfig: null,
    } as never);
    const response = await ingest("logs", JSON.stringify({ msg: "hello", id: "x".repeat(100) }));
    expect(response.status).toBe(200);
    const { ids } = (await response.json()) as { ids: string[] };
    expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/);

    const envelope = await ingest(
      "envelope/",
      `{"event_id":"abc"}\n{"type":"event","length":"5"}\n{"message":"kept"}\n`,
    );
    expect(envelope.status).toBe(200);
    expect(stored(pushed).at(-1)?.envelopeItems).toContain("kept");
  });
});

describe("Event fields the pipeline reads", () => {
  it("keeps a numeric user id and answers 400 for fields of the wrong type", async () => {
    const { pushed } = sdkApp();
    const post = (event: object) => ingest("store/", JSON.stringify(event));
    expect((await post({ message: "m", user: { id: 42 } })).status).toBe(200);
    expect(JSON.parse(stored(pushed).at(-1)!.issueEvents!)[0].user).toBe("42");
    for (const event of [
      { user: { id: {} } },
      { user: { email: 5 } },
      { fingerprint: [1] },
    ])
      expect((await post(event)).status).toBe(400);
    for (const item of [
      '{"type":"session"}\n{"sid":"s","attrs":{"release":5}}',
      '{"type":"sessions"}\n{"aggregates":[{"exited":"1"}]}',
    ])
      expect((await ingest("envelope/", `{}\n${item}\n`)).status).toBe(400);
  });
});

describe("OTLP span ids", () => {
  it("answers 400 for an id that is not a short string", async () => {
    sdkApp();
    for (const spanId of [12345, "x".repeat(65)])
      expect(
        (
          await ingest(
            "otlp/v1/traces",
            JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [{ traceId: "t", spanId }] }] }] }),
          )
        ).status,
      ).toBe(400);
  });
});

describe("OTLP/JSON special float values", () => {
  it("accepts NaN and Infinity sent as strings", async () => {
    sdkApp();
    const metric = (point: string) =>
      `{"resourceMetrics":[{"scopeMetrics":[{"metrics":[{"name":"m","gauge":{"dataPoints":[${point}]}},{"name":"h","histogram":{"dataPoints":[{"sum":"Infinity","count":"1"}]}}]}]}]}`;
    expect((await ingest("otlp/v1/metrics", metric('{"asDouble":"NaN"}'))).status).toBe(200);
    const logs =
      '{"resourceLogs":[{"scopeLogs":[{"logRecords":[{"body":{"doubleValue":"Infinity"}}]}]}]}';
    expect((await ingest("otlp/v1/logs", logs)).status).toBe(200);
  });
});

describe("OTLP traces nested deeper than the converters can read", () => {
  it("answers 400, not 500, for every platform", async () => {
    const depth = 80_000;
    const body =
      '{"resourceSpans":[{"scopeSpans":[{"spans":[{"traceId":"a","spanId":"b","attributes":[{"key":"k","value":' +
      '{"arrayValue":{"values":['.repeat(depth) +
      "{}" +
      "]}}".repeat(depth) +
      "}]}]}]}]}";
    for (const platform of ["service", "ai"] as const) {
      sdkApp(platform);
      expect((await ingest("otlp/v1/traces", body)).status).toBe(400);
    }
  });
});

describe("OTLP traces to an ai app", () => {
  const traceId = "0af7651916cd43dd8448eb211c80319c";
  const body = JSON.stringify({
    resourceSpans: [
      {
        resource: {
          attributes: [
            { key: "service.version", value: { stringValue: "2.0.0" } },
          ],
        },
        scopeSpans: [
          {
            spans: [
              {
                traceId,
                spanId: "b7ad6b7169203331",
                name: "chat gpt-4o",
                kind: 3,
                startTimeUnixNano: "1700000000000000000",
                endTimeUnixNano: "1700000001500000000",
                attributes: [
                  {
                    key: "gen_ai.operation.name",
                    value: { stringValue: "chat" },
                  },
                  {
                    key: "gen_ai.provider.name",
                    value: { stringValue: "openai" },
                  },
                  {
                    key: "gen_ai.request.model",
                    value: { stringValue: "gpt-4o" },
                  },
                  {
                    key: "gen_ai.usage.input_tokens",
                    value: { intValue: "1000" },
                  },
                  {
                    key: "gen_ai.usage.output_tokens",
                    value: { intValue: "200" },
                  },
                  {
                    key: "gen_ai.input.messages",
                    value: { stringValue: "hello" },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  });
  const aiConfig = {
    contentMode: "off" as const,
    redactions: [],
  };

  it("stores each model call, and samples its cost, tokens and latency", async () => {
    const { samples } = sdkApp("ai", aiConfig);
    expect((await ingest("otlp/v1/traces", body)).status).toBe(200);

    const calls = samples.mock.calls.filter(
      ([subject]) => subject === TOPICS.LLM_CALLS,
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]![1]).toMatchObject([
      {
        projectId,
        appId,
        traceId,
        spanId: "b7ad6b7169203331",
        kind: "generation",
        model: "gpt-4o",
        inputTokens: 1000,
        outputTokens: 200,
        costUsd: 0.0045,
        release: "2.0.0",
        input: "",
        startedAt: "2023-11-14T22:13:20.000Z",
      },
    ]);
    expect(
      typeof (calls[0]![1] as { receivedAt: string }[])[0]!.receivedAt,
    ).toBe("string");

    const rows = samples.mock.calls
      .filter(([subject]) => subject === TOPICS.METRICS)
      .flatMap(
        ([, batch]) =>
          batch as {
            eventId: string;
            metric: string;
            value: number;
            dimension: string;
          }[],
      )
      .filter((row) => row.metric.startsWith("llm_"));
    expect(
      rows.map(({ metric, value, dimension, eventId }) => ({
        metric,
        value,
        dimension,
        eventId,
      })),
    ).toEqual([
      {
        metric: "llm_cost",
        value: 0.0045,
        dimension: "gpt-4o",
        eventId: "b7ad6b7169203331",
      },
      {
        metric: "llm_tokens",
        value: 1200,
        dimension: "gpt-4o",
        eventId: "b7ad6b7169203331",
      },
      {
        metric: "llm_latency",
        value: 1500,
        dimension: "gpt-4o",
        eventId: "b7ad6b7169203331",
      },
    ]);
  });

  it("stores calls before any setup is saved with no content and the built-in price, keeps prompt content out of the stored events, and stores no calls for an app of another platform", async () => {
    {
      const { samples } = sdkApp("ai");
      await ingest("otlp/v1/traces", body);
      const [, rows] = samples.mock.calls.find(
        ([subject]) => subject === TOPICS.LLM_CALLS,
      )!;
      expect(rows).toMatchObject([{ costUsd: 0.0045, input: "" }]);
      const metricRows = samples.mock.calls
        .filter(([subject]) => subject === TOPICS.METRICS)
        .flatMap(([, batch]) => batch as { metric: string }[]);
      expect(metricRows.some((row) => row.metric === "llm_cost")).toBe(true);
    }
    {
      mock.clearAllMocks();
      const { pushed } = sdkApp("ai", { ...aiConfig, contentMode: "full" });
      await ingest("otlp/v1/traces", body);
      expect(JSON.stringify(stored(pushed))).not.toContain("hello");
      expect(stored(pushed)).not.toHaveLength(0);
    }
    {
      mock.clearAllMocks();
      const { samples } = sdkApp("backend");
      expect((await ingest("otlp/v1/traces", body)).status).toBe(200);
      expect(
        samples.mock.calls.some(([subject]) => subject === TOPICS.LLM_CALLS),
      ).toBe(false);
    }
  });
});

describe("LLM scores", () => {
  const score = {
    traceId: "0af7651916cd43dd8448eb211c80319c",
    spanId: "b7ad6b7169203331",
    name: "thumb",
    value: true,
    comment: "helpful",
  };

  it("stores a score an SDK sends for a call of an ai app, takes the source the SDK names but never a human one, and refuses a malformed score or an app that is not ai (400) and an unknown key (401)", async () => {
    {
      const { samples } = sdkApp("ai");
      expect((await ingest("llm/scores", JSON.stringify(score))).status).toBe(200);
      const [subject, rows] = samples.mock.calls.find(
        ([subject]) => subject === TOPICS.LLM_SCORES,
      )!;
      expect(subject).toBe(TOPICS.LLM_SCORES);
      expect(rows).toMatchObject([
        { projectId, appId, ...score, value: 1, source: "user", label: "true" },
      ]);
    }
    {
      mock.clearAllMocks();
      const { samples } = sdkApp("ai");
      await ingest("llm/scores", JSON.stringify({ ...score, source: "judge" }));
      expect(samples.mock.calls[0]![1]).toMatchObject([{ source: "judge" }]);
      expect(
        (await ingest("llm/scores", JSON.stringify({ ...score, source: "human" }))).status,
      ).toBe(400);
    }
    {
      mock.clearAllMocks();
      const { samples } = sdkApp("ai");
      for (const body of ["nope", "{}", JSON.stringify({ ...score, name: "" })])
        expect((await ingest("llm/scores", body)).status).toBe(400);
      expect(samples).not.toHaveBeenCalled();

      sdkApp("backend");
      expect((await ingest("llm/scores", JSON.stringify(score))).status).toBe(400);
      spyOn(appDAO, "findByPublicKey").mockResolvedValue(undefined);
      expect((await ingest("llm/scores", JSON.stringify(score))).status).toBe(401);
    }
  });
});

describe("OTLP traces over protobuf", () => {
  const traceId = "0af7651916cd43dd8448eb211c80319c";
  const spanId = "b7ad6b7169203331";
  const body = len(
    1,
    len(
      2,
      len(
        2,
        Buffer.concat([
          len(1, Buffer.from(traceId, "hex")),
          len(2, Buffer.from(spanId, "hex")),
          len(5, "chat"),
          fixed64(7, 1700000000000000000n),
          fixed64(8, 1700000000150000000n),
          len(9, keyValue("gen_ai.request.model", stringValue("gpt-4o"))),
        ]),
      ),
    ),
  );
  const post = (payload: Uint8Array, headers: Record<string, string> = {}) =>
    ingestApp.handle(
      new Request(`http://unit/api/1/otlp/v1/traces?sentry_key=${publicKey}`, {
        method: "POST",
        body: payload as BodyInit,
        headers: { "content-type": "application/x-protobuf", ...headers },
      }),
    );

  it("answers 400 for a span id longer than the schema allows", async () => {
    sdkApp();
    const span = len(1, len(2, len(2, len(2, Buffer.alloc(65, 1)))));
    expect((await post(span)).status).toBe(400);
  });

  it("stores a protobuf body like the JSON one, reads a gzipped one, rejects a gzip body that does not inflate or a protobuf body that does not decode (400) and one over the cap (413)", async () => {
    {
      const { pushed } = sdkApp();
      const response = await post(body);
      expect(await response.json()).toEqual({ ids: [spanId] });
      expect(JSON.parse(stored(pushed)[0]!.envelopeItems)).toMatchObject([
        {
          header: { type: "transaction" },
          payload: { transaction: "chat", trace_id: traceId },
        },
      ]);
    }
    {
      mock.clearAllMocks();
      sdkApp();
      const response = await post(Bun.gzipSync(body), {
        "content-encoding": "gzip",
      });
      expect(await response.json()).toEqual({ ids: [spanId] });
    }
    {
      mock.clearAllMocks();
      sdkApp();
      const response = await post(body, { "content-encoding": "gzip" });
      expect(response.status).toBe(400);
    }
    {
      mock.clearAllMocks();
      const { pushed } = sdkApp();
      expect((await post(body.subarray(0, 12))).status).toBe(400);
      process.env.INGEST_MAX_OTLP_BYTES = "10";
      expect((await post(body)).status).toBe(413);
      delete process.env.INGEST_MAX_OTLP_BYTES;
      expect(pushed).not.toHaveBeenCalled();
    }
    {
      const { pushed } = sdkApp();
      process.env.INGEST_MAX_OTLP_SPANS = "1";
      const emptySpans = len(1, len(2, Buffer.concat([len(2, Buffer.alloc(0)), len(2, Buffer.alloc(0))])));
      expect((await post(emptySpans)).status).toBe(413);
      delete process.env.INGEST_MAX_OTLP_SPANS;
      expect(pushed).not.toHaveBeenCalled();
    }
  });
});

describe("OTLP logs", () => {
  const record = (extra: Record<string, unknown>) => ({
    timeUnixNano: "1700000000000000000",
    severityNumber: 17,
    body: { stringValue: "payment failed" },
    ...extra,
  });
  const body = (records: unknown[], resourceAttributes: unknown[] = []) =>
    JSON.stringify({
      resourceLogs: [
        {
          resource: { attributes: resourceAttributes },
          scopeLogs: [{ logRecords: records }],
        },
      ],
    });

  it("stores each record as a log event with its level, time, tags and trace ids", async () => {
    const { pushed } = sdkApp();
    const response = await ingest(
      "otlp/v1/logs",
      body(
        [
          record({
            attributes: [{ key: "order", value: { intValue: "7" } }],
            traceId: "a".repeat(32),
            spanId: "b".repeat(16),
          }),
          record({ severityNumber: 9, body: { stringValue: "started" } }),
          record({ severityNumber: 13, body: { kvlistValue: { values: [{ key: "k", value: { stringValue: "v" } }] } } }),
          record({ body: { stringValue: "" } }),
        ],
        [
          { key: "service.name", value: { stringValue: "checkout" } },
          { key: "host.name", value: { stringValue: "pod-a" } },
        ],
      ),
    );
    expect(response.status).toBe(200);
    const events = stored(pushed).map((message) => {
      const items = JSON.parse(message.envelopeItems) as { payload: Record<string, unknown> }[];
      return items[0]!.payload;
    });
    expect(events).toHaveLength(3);
    expect(events[0]).toMatchObject({
      message: "payment failed",
      level: "error",
      timestamp: "2023-11-14T22:13:20.000Z",
      trace_id: "a".repeat(32),
      span_id: "b".repeat(16),
      tags: { order: "7", "service.name": "checkout", service: "checkout", host: "pod-a" },
    });
    expect(events.map((event) => event.level)).toEqual(["error", "info", "warning"]);
    expect(events[2]!.message).toBe('{"k":"v"}');
  });

  it("refuses an app that is not a service (400), a payload that is not OTLP/JSON (400) and more than 100 records (413), and accepts an empty export", async () => {
    {
      const { pushed } = sdkApp("backend");
      expect((await ingest("otlp/v1/logs", body([record({})]))).status).toBe(400);
      sdkApp();
      for (const payload of ['{"foo":"bar"}', "0a120a08011200"])
        expect((await ingest("otlp/v1/logs", payload)).status).toBe(400);
      expect(
        (await ingest("otlp/v1/logs", body(Array.from({ length: 101 }, () => record({}))))).status,
      ).toBe(413);
      expect(pushed).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      sdkApp();
      expect(await (await ingest("otlp/v1/logs", '{"resourceLogs":[]}')).json()).toEqual({ ids: [] });
    }
  });
});

describe("replay offload", () => {
  const start = 1_700_000_000_000;
  const recording = (startMs = start) => [
    { type: 4, timestamp: startMs },
    { type: 3, timestamp: startMs + 5 },
  ];
  const envelope = (
    header: Record<string, unknown>,
    items: [string, unknown][],
  ) =>
    [
      JSON.stringify(header),
      ...items.flatMap(([type, payload]) => [
        JSON.stringify({ type }),
        JSON.stringify(payload),
      ]),
    ].join("\n");
  const keyOf = (replayKey: string, eventId: string, index: number) =>
    `${replayObjectPrefix(projectId, appId, replayKey)}${String(start).padStart(16, "0")}-${eventId}-${index}.json`;

  /** A frontend app over an in-memory object store. */
  function offload(write: () => Promise<void> = async () => {}) {
    const { pushed } = sdkApp("frontend");
    const writes = new Map<string, string>();
    const encodings: (string | undefined)[] = [];
    const store = spyOn(objectStoreModule, "objectStore").mockReturnValue({
      write: async (
        key: string,
        body: Uint8Array<ArrayBuffer>,
        options: { contentEncoding?: string },
      ) => {
        await write();
        writes.set(key, new TextDecoder().decode(Bun.gunzipSync(body)));
        encodings.push(options.contentEncoding);
      },
      delete: async () => {},
    } as never);
    spyOn(sourceMaps, "symbolicateFrames").mockResolvedValue(undefined);
    const items = () =>
      JSON.parse(stored(pushed).at(-1)!.envelopeItems) as {
        header: { type: string };
        payload: unknown;
      }[];
    return { writes, encodings, store, items };
  }

  it("writes a recording gzipped under its replay id and segment start keeping only its key, or by the error's replay context, else by the stored event's id", async () => {
    {
      const { writes, encodings, items } = offload();
      const id = crypto.randomUUID();
      const replayEvent = { replay_id: "r1", segment_id: 3 };

      await ingest(
        "envelope/",
        envelope({ event_id: id }, [
          ["replay_event", replayEvent],
          ["replay_recording", recording()],
        ]),
      );

      const key = keyOf("r1", id, 1);
      expect([...writes]).toEqual([[key, JSON.stringify(recording())]]);
      expect(encodings).toEqual(["gzip"]);
      expect(items().map(({ payload }) => payload)).toEqual([
        replayEvent,
        { key },
      ]);
    }
    {
      mock.clearAllMocks();
      const { writes } = offload();
      const id = crypto.randomUUID();

      await ingest(
        "envelope/",
        envelope({ event_id: id }, [
          ["event", { contexts: { replay: { replay_id: "r2" } } }],
          ["replay_recording", recording()],
        ]),
      );
      await ingest(
        "envelope/",
        envelope({ event_id: id }, [["replay_recording", recording()]]),
      );
      // No header id: the segment is named after the id the event is stored under.
      const response = await ingest(
        "envelope/",
        envelope({}, [
          ["replay_event", { replay_id: "r3" }],
          ["replay_recording", recording()],
        ]),
      );
      const { id: storedId } = (await response.json()) as { id: string };

      expect([...writes.keys()]).toEqual([
        keyOf("r2", id, 1),
        keyOf(id, id, 0),
        keyOf("r3", storedId, 1),
      ]);
    }
  });

  it("drops an ai app's replay items too, keeping the rest", async () => {
    const { pushed } = sdkApp("ai");
    const store = spyOn(objectStoreModule, "objectStore");
    await ingest(
      "envelope/",
      envelope({ event_id: crypto.randomUUID() }, [
        ["event", { message: "kept" }],
        ["replay_event", { replay_id: "r" }],
        ["replay_recording", recording()],
      ]),
    );
    expect(
      JSON.parse(stored(pushed)[0]!.envelopeItems).map(
        (item: { header: { type: string } }) => item.header.type,
      ),
    ).toEqual(["event"]);
    expect(store).not.toHaveBeenCalled();
  });

  it("drops a recording when the object store write fails, never publishing it to NATS, and drops a service app's replay items keeping the rest", async () => {
    {
      spyOn(console, "error").mockImplementation(() => {});
      const { items } = offload(() => Promise.reject(new Error("down")));

      const response = await ingest(
        "envelope/",
        envelope({ event_id: crypto.randomUUID() }, [
          ["event", { message: "kept" }],
          ["replay_recording", recording()],
        ]),
      );

      expect(response.status).toBe(200);
      expect(items().map((item) => item.header.type)).toEqual(["event"]);
    }
    {
      mock.clearAllMocks();
      const { pushed } = sdkApp();
      const store = spyOn(objectStoreModule, "objectStore");

      await ingest(
        "envelope/",
        envelope({ event_id: crypto.randomUUID() }, [
          ["event", { message: "kept" }],
          ["replay_event", { replay_id: "r" }],
          ["replay_recording", recording()],
        ]),
      );

      expect(
        JSON.parse(stored(pushed)[0]!.envelopeItems).map(
          (item: { header: { type: string } }) => item.header.type,
        ),
      ).toEqual(["event"]);
      expect(store).not.toHaveBeenCalled();
    }
  });
});

describe("pushed Prometheus metrics", () => {
  const body = [
    "# HELP queue_depth jobs waiting",
    'queue_depth{queue="emails"} 4',
    'queue_depth{queue="sms"} 1',
    "duration 9",
    "event_count 2",
    "unrelated_total 7",
  ].join("\n");

  it("stores each series as a sample of the app under one event id", async () => {
    const { samples } = sdkApp();
    const response = await ingest("metrics", body);
    expect(response.status).toBe(200);
    const [subject, pushed] = samples.mock.calls[0]! as unknown as [
      string,
      { projectId: string; appId: string; eventId: string; metric: string; value: number; dimension: string }[],
    ];
    expect(subject).toBe(TOPICS.METRICS);
    expect(pushed.map(({ metric, value, dimension }) => [metric, value, dimension])).toEqual([
      ["queue_depth", 4, 'queue="emails"'],
      ["queue_depth", 1, 'queue="sms"'],
      ["unrelated_total", 7, ""],
    ]);
    expect(new Set(pushed.map((sample) => sample.eventId)).size).toBe(1);
    expect(pushed.every((sample) => sample.appId === appId && sample.projectId === projectId)).toBe(true);
  });

  it("refuses an app that is not a service (400) and a body without samples (400), takes 1000 series and refuses more rather than dropping them silently (413), and a request without a known key (401)", async () => {
    {
      const { samples } = sdkApp("backend");
      expect((await ingest("metrics", body)).status).toBe(400);
      sdkApp();
      expect((await ingest("metrics", "# only a comment\nduration 3")).status).toBe(400);
      expect(samples).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      const { samples } = sdkApp();
      const series = (count: number) =>
        Array.from({ length: count }, (_, i) => `m{i="${i}"} 1`).join("\n");
      expect((await ingest("metrics", series(1000))).status).toBe(200);
      expect((await ingest("metrics", series(1001))).status).toBe(413);
      expect(samples).toHaveBeenCalledTimes(1);
    }
    {
      mock.clearAllMocks();
      spyOn(appDAO, "findByPublicKey").mockResolvedValue(undefined);
      expect((await ingest("metrics", body, "sentry_key=nope")).status).toBe(401);
    }
  });
});

describe("OTLP metrics", () => {
  const attrs = (record: Record<string, string | number>) =>
    Object.entries(record).map(([key, value]) => ({
      key,
      value: typeof value === "number" ? { intValue: String(value) } : { stringValue: value },
    }));
  const request = (metrics: unknown[]) =>
    JSON.stringify({ resourceMetrics: [{ scopeMetrics: [{ metrics }] }] });
  const stored = (samples: ReturnType<typeof sdkApp>["samples"]) =>
    (samples.mock.calls[0]?.[1] ?? []) as unknown as {
      metric: string;
      value: number;
      dimension: string;
      tags: Record<string, string>;
      eventId: string;
    }[];

  it("stores gauges and cumulative sums per attribute set, and a histogram's sum and count", async () => {
    const { samples } = sdkApp("backend");
    const response = await ingest(
      "otlp/v1/metrics",
      request([
        {
          name: "queue.depth",
          gauge: {
            dataPoints: [
              { attributes: attrs({ queue: "emails" }), asInt: "4" },
              { attributes: attrs({ queue: "sms" }), asDouble: 1.5 },
            ],
          },
        },
        {
          name: "orders.total",
          sum: {
            aggregationTemporality: 2,
            isMonotonic: true,
            dataPoints: [{ asInt: "42" }],
          },
        },
        {
          name: "http.duration",
          histogram: {
            aggregationTemporality: "AGGREGATION_TEMPORALITY_CUMULATIVE",
            dataPoints: [{ attributes: attrs({ route: "/pay" }), count: "5", sum: 12.5 }],
          },
        },
        { name: "duration", gauge: { dataPoints: [{ asInt: "9" }] } },
      ]),
    );
    expect(response.status).toBe(200);
    expect(stored(samples).map(({ metric, value, dimension }) => [metric, value, dimension])).toEqual([
      ["queue.depth", 4, 'queue="emails"'],
      ["queue.depth", 1.5, 'queue="sms"'],
      ["orders.total", 42, ""],
      ["http.duration_sum", 12.5, 'route="/pay"'],
      ["http.duration_count", 5, 'route="/pay"'],
    ]);
    expect(stored(samples)[0]!.tags).toEqual({ queue: "emails" });
    expect(new Set(stored(samples).map((sample) => sample.eventId)).size).toBe(1);
  });

  it("keeps the same series of two service instances apart", async () => {
    const { samples } = sdkApp("backend");
    const resource = (instance: string, value: string) => ({
      resource: { attributes: attrs({ "service.instance.id": instance, "host.name": "h" }) },
      scopeMetrics: [
        { metrics: [{ name: "queue.depth", gauge: { dataPoints: [{ asInt: value }] } }] },
      ],
    });
    await ingest(
      "otlp/v1/metrics",
      JSON.stringify({ resourceMetrics: [resource("pod-a", "4"), resource("pod-b", "6")] }),
    );
    expect(stored(samples).map(({ value, dimension }) => [value, dimension])).toEqual([
      [4, 'service.instance.id="pod-a"'],
      [6, 'service.instance.id="pod-b"'],
    ]);
  });

  it("refuses delta temporality (400), a payload that is not OTLP/JSON (400), and more than 1000 samples (413)", async () => {
    const { samples } = sdkApp("backend");
    const delta = request([
      { name: "orders", sum: { aggregationTemporality: 1, dataPoints: [{ asInt: "1" }] } },
    ]);
    expect((await ingest("otlp/v1/metrics", delta)).status).toBe(400);
    for (const body of ['{"foo":"bar"}', "0a120a08011200"])
      expect((await ingest("otlp/v1/metrics", body)).status).toBe(400);
    const many = request([
      { name: "m", gauge: { dataPoints: Array.from({ length: 1001 }, (_, i) => ({ attributes: attrs({ i }), asInt: "1" })) } },
    ]);
    expect((await ingest("otlp/v1/metrics", many)).status).toBe(413);
    expect(samples).not.toHaveBeenCalled();
  });

  it("accepts an empty batch", async () => {
    const { samples } = sdkApp();
    expect((await ingest("otlp/v1/metrics", '{"resourceMetrics":[]}')).status).toBe(200);
    expect(samples).not.toHaveBeenCalled();
  });
});
