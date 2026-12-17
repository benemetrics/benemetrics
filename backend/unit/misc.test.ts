/**
 * Remaining pure-domain branches: flag validation, release validation,
 * metric sample extraction, the OTLP value/kind switches, Prometheus
 * parsing, channel redaction, the egress guard, the log regex gate, the
 * scrape schedule and ClickHouse parameter composition.
 */
import { describe, it, expect, spyOn } from "bun:test";
import {
  assertTargetingRules,
  assertValue,
  assertVariants,
} from "../domain/flag-validation";
import { expectHttpError } from "./assert-http";
import { extractMetricSamples } from "../domain/metrics-samples";
import { validRelease } from "../domain/envelope";
import { convertOtlpToEnvelopes } from "../domain/otlp-convert";
import type { ParsedItem } from "../domain/envelope";
import {
  assertSafeEgressUrl,
  fetchEgress,
  isDisallowedLiteral,
} from "../domain/egress";
import { checkLogRegex, parseInput } from "shared/log-pipeline";
import { appServiceDAO } from "db/dao/apps";
import * as egress from "../domain/egress";
import {
  linesOf,
  parsePrometheusText,
  scrapeDueTargets,
} from "../domain/prometheus";
import { mergeParams, raw, where } from "clickhouse/params";

describe("flag validation", () => {
  it("checks variant uniqueness and weight totals", () => {
    expect(() =>
      assertVariants(
        [
          { key: "a", weight: 50, value: 1 },
          { key: "b", weight: 50, value: 1 },
        ],
        "number",
      ),
    ).not.toThrow();
    expect(() =>
      assertVariants([{ key: "a", weight: 40, value: 1 }], "number"),
    ).not.toThrow();
    expectHttpError(
      () =>
        assertVariants(
          [
            { key: "a", weight: 50, value: 1 },
            { key: "a", weight: 50, value: 1 },
          ],
          "number",
        ),
      400,
      "unique",
    );
    expectHttpError(
      () =>
        assertVariants(
          [
            { key: "a", weight: 60, value: 1 },
            { key: "b", weight: 60, value: 1 },
          ],
          "number",
        ),
      400,
      "exceed 100",
    );
  });

  it("enforces the declared flag value type", () => {
    expectHttpError(() => assertValue("boolean", "true"), 400, "boolean");
    expectHttpError(() => assertValue("number", Infinity), 400, "finite");
    expectHttpError(() => assertValue("string", 1), 400, "string");
    expectHttpError(() => assertValue("json", "{"), 400, "valid JSON");
    expectHttpError(
      () => assertValue("json", 1),
      400,
      "requires a JSON string value",
    );
    expect(() => assertValue("json", '{"a":1}')).not.toThrow();
    expect(() => assertValue("unknown", 1)).not.toThrow();
  });

  it("validates targeting attributes and array operators", () => {
    expectHttpError(
      () =>
        assertTargetingRules([
          { attribute: "plan", operator: "equals", value: "pro" },
        ]),
      400,
      'must start with "user." or "context."',
    );
    expectHttpError(
      () =>
        assertTargetingRules([
          { attribute: "user.plan", operator: "in", value: "pro" },
        ]),
      400,
      "requires an array",
    );
    expectHttpError(
      () =>
        assertTargetingRules([
          { attribute: "user.plan", operator: "equals", value: ["pro"] },
        ]),
      400,
      "requires a scalar",
    );
  });
});

describe("validRelease", () => {
  it("keeps bounded, query-safe strings only", () => {
    expect(validRelease("1.2.3-beta+abc")).toBe("1.2.3-beta+abc");
    expect(validRelease("x".repeat(200))).toHaveLength(200);
    for (const bad of ["", "x".repeat(201), 'a"b', "a\nb", "a\tb", 1, null]) {
      expect(validRelease(bad)).toBeNull();
    }
  });
});

describe("extractMetricSamples", () => {
  function item(
    header: Partial<ParsedItem["header"]> & Pick<ParsedItem["header"], "type">,
    payload: unknown,
  ): ParsedItem {
    return {
      header: { content_type: "application/json", length: 0, ...header },
      payload,
    };
  }

  it("extracts event levels, tags, dimensions and measurements", () => {
    const samples = extractMetricSamples({
      projectId: "p",
      appId: "a",
      eventId: "e",
      receivedAt: "2026-01-01T00:00:00.000Z",
      items: [
        item(
          { type: "event" },
          {
            transaction: "GET /x",
            level: "fatal",
            tags: { plan: "pro", count: 2, flag: true, ignored: null },
          },
        ),
        item({ type: "event" }, { level: "warning" }),
        item({ type: "event" }, { level: "INFO" }),
        item({ type: "event" }, { level: 42 }),
        item(
          { type: "transaction" },
          {
            start_timestamp: 1,
            timestamp: 2,
            measurements: {
              lcp: 1.5,
              string: "2.5",
              duration: 3,
              bad: "nope",
              object: { value: 4 },
            },
          },
        ),
        item({ type: "transaction" }, { start_timestamp: "x", timestamp: 2 }),
        item({ type: "span" }, { foo: "bar" }),
        item({ type: "event" }, "not-an-object"),
      ],
    });

    // Per item: every item counts as an event; fatal gets its own counter;
    // a missing or non-string level is an error; a timed transaction adds
    // its computed duration (ms, overriding the payload's), failure_rate and
    // its numeric measurements.
    expect(
      samples.map(({ metric, dimension, value }) => [metric, dimension, value]),
    ).toEqual([
      ["event_count", "GET /x", 1],
      ["fatal_count", "GET /x", 1],
      ["event_count", "", 1],
      ["event_count", "", 1],
      ["event_count", "", 1],
      ["error_count", "", 1],
      ["event_count", "", 1],
      ["duration", "", 1000],
      ["failure_rate", "", 0],
      ["lcp", "", 1.5],
      ["string", "", 2.5],
      ["object", "", 4],
      ["event_count", "", 1],
      ["event_count", "", 1],
      ["error_count", "", 1],
    ]);
    expect(samples.every((sample) => sample.projectId === "p")).toBe(true);
    const fatal = samples.find((sample) => sample.metric === "fatal_count");
    expect(fatal?.tags).toEqual({ plan: "pro", count: "2", flag: "true" });
    expect(samples.find((sample) => sample.metric === "string")?.value).toBe(
      2.5,
    );
  });

  it("records a 0/1 failure_rate sample per timed transaction", () => {
    const transaction = (status: unknown) =>
      item(
        { type: "transaction" },
        {
          start_timestamp: 1,
          timestamp: 2,
          contexts: { trace: { status } },
          measurements: { failure_rate: 5 },
        },
      );
    const failures = extractMetricSamples({
      projectId: "p",
      appId: "a",
      eventId: "e",
      receivedAt: "2026-01-01T00:00:00.000Z",
      items: [
        transaction("ok"),
        transaction("cancelled"),
        transaction(undefined),
        transaction("internal_error"),
        item({ type: "transaction" }, { start_timestamp: "x", timestamp: 2 }),
        item({ type: "event" }, { level: "error" }),
      ],
    })
      .filter((sample) => sample.metric === "failure_rate")
      .map((sample) => sample.value);
    expect(failures).toEqual([0, 0, 0, 1]);
  });

  it("drops SDK measurements named like a derived counter", () => {
    const samples = extractMetricSamples({
      projectId: "p",
      appId: "a",
      eventId: "e",
      receivedAt: "2026-01-01T00:00:00.000Z",
      items: [
        item(
          { type: "transaction" },
          { measurements: { error_count: 9, session_total: 9, lcp: 1 } },
        ),
      ],
    });
    expect(samples.map((sample) => sample.metric)).toEqual([
      "event_count",
      "lcp",
    ]);
  });

  it("counts sessions per release: one sample per metric and release", () => {
    const samples = extractMetricSamples({
      projectId: "p",
      appId: "a",
      eventId: "e",
      receivedAt: "2026-01-01T00:00:00.000Z",
      items: [
        item(
          { type: "session" },
          { init: true, status: "ok", attrs: { release: "1.0" } },
        ),
        item(
          { type: "session" },
          { init: true, status: "crashed", attrs: { release: "1.0" } },
        ),
        // A later update of an already-counted session: crash only.
        item(
          { type: "session" },
          { status: "crashed", attrs: { release: "2.0" } },
        ),
        // Abnormal is not a crash; an ongoing update adds nothing.
        item(
          { type: "session" },
          { init: true, status: "abnormal", attrs: { release: "2.0" } },
        ),
        item({ type: "session" }, { status: "ok", attrs: { release: "3.0" } }),
        item(
          { type: "sessions" },
          {
            attrs: { release: "1.0" },
            aggregates: [
              { exited: 3, errored: "1", crashed: 2 },
              { abnormal: 1, crashed: "bad" },
              // Negative counts from a broken SDK are ignored.
              { exited: -5, crashed: -1 },
            ],
          },
        ),
      ],
    });

    const counts = samples.map(({ metric, dimension, value }) => [
      metric,
      dimension,
      value,
    ]);
    expect(counts).toEqual([
      ["session_total", "1.0", 9],
      ["session_crashed", "1.0", 3],
      ["session_total", "2.0", 1],
      ["session_crashed", "2.0", 1],
    ]);
  });
});

describe("OTLP value and kind switches", () => {
  it("unwraps bool, array and kvlist values and all span kinds", () => {
    const envelopes = convertOtlpToEnvelopes({
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: [
                {
                  traceId: "t",
                  spanId: "root",
                  kind: 4,
                  startTimeUnixNano: "1",
                  endTimeUnixNano: "2",
                  attributes: [
                    { key: "bool", value: { boolValue: true } },
                    {
                      key: "array",
                      value: {
                        arrayValue: {
                          values: [{ intValue: "1" }, { stringValue: "x" }],
                        },
                      },
                    },
                    {
                      key: "kv",
                      value: {
                        kvlistValue: {
                          values: [
                            { key: "a", value: { doubleValue: 1.5 } },
                            { key: "", value: { boolValue: false } },
                          ],
                        },
                      },
                    },
                    { key: "missing", value: {} },
                  ],
                },
                {
                  traceId: "t",
                  spanId: "child",
                  parentSpanId: "root",
                  kind: 5,
                  status: { code: 2 },
                },
              ],
            },
          ],
        },
      ],
    });

    const transaction = envelopes![0]!.items[0]!.payload as Record<
      string,
      unknown
    >;
    expect(transaction.op).toBe("producer");
    expect(transaction.tags).toEqual({
      bool: "true",
      array: JSON.stringify([1, "x"]),
      kv: JSON.stringify({ a: 1.5 }),
    });
    const spans = transaction.spans as Array<Record<string, unknown>>;
    expect(spans[0]?.op).toBe("consumer");
    expect(spans[0]?.status).toBe("error");
  });
});

describe("parsePrometheusText", () => {
  it("rejects oversized scrape lines across and within chunks", async () => {
    const stream = (chunks: string[]) => new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
        controller.close();
      },
    });
    for (const chunks of [[`${"x".repeat(65537)}\n`], ["x".repeat(65536), "x\n"], [`${"é".repeat(32769)}\n`]])
      await expect(Array.fromAsync(linesOf(stream(chunks)))).rejects.toThrow("scrape line too long");
    expect(await Array.fromAsync(linesOf(stream(["a\n", "é\nb"])))).toEqual(["a", "é", "b"]);
  });
  it("skips series named like a metric derived from events", async () => {
    const samples = await parsePrometheusText([
      "error_count 7",
      "event_count 7",
      "duration 7",
      "failure_rate 1",
      "queue_depth 3",
    ]);
    expect(samples.map((sample) => sample.metric)).toEqual(["queue_depth"]);
  });

  it("parses counters, gauges, labels and timestamps", async () => {
    const samples = await parsePrometheusText([
      "# HELP checkout_orders_total Total orders.",
      "# TYPE checkout_orders_total counter",
      'checkout_orders_total{route="/pay",code="200"} 42 1395066363000',
      'checkout_orders_total{code="500",route="/pay"} 3',
      "checkout_temp_celsius 23.5",
      "",
    ]);
    // Each label set is its own dimension, in label-name order.
    expect(samples).toEqual([
      {
        metric: "checkout_orders_total",
        value: 42,
        dimension: 'code="200",route="/pay"',
        tags: { route: "/pay", code: "200" },
      },
      {
        metric: "checkout_orders_total",
        value: 3,
        dimension: 'code="500",route="/pay"',
        tags: { route: "/pay", code: "500" },
      },
      {
        metric: "checkout_temp_celsius",
        value: 23.5,
        dimension: "",
        tags: {},
      },
    ]);
  });

  it("skips buckets, non-finite values, malformed lines and filters prefixes", async () => {
    const lines = [
      'http_request_duration_seconds_bucket{le="0.1"} 5',
      "http_request_duration_seconds_sum 12.5",
      "http_request_duration_seconds_count 5",
      "broken_nan NaN",
      "broken_inf +Inf",
      "not a sample line",
      "other_metric 1",
    ];
    expect(
      (await parsePrometheusText(lines)).map((s) => s.metric).sort(),
    ).toEqual([
      "http_request_duration_seconds_count",
      "http_request_duration_seconds_sum",
      "other_metric",
    ]);
    expect(
      (await parsePrometheusText(lines, ["http_request_duration_seconds_"]))
        .map((s) => s.metric)
        .sort(),
    ).toEqual([
      "http_request_duration_seconds_count",
      "http_request_duration_seconds_sum",
    ]);
  });

  it("unescapes label values", async () => {
    const [sample] = await parsePrometheusText([
      'msg_total{path="a\\"b\\\\c\\nd"} 1',
    ]);
    expect(sample?.tags).toEqual({ path: 'a"b\\c\nd' });
  });

  it("stops reading the source once it has 1000 samples", async () => {
    let read = 0;
    async function* endless() {
      for (;;) {
        read += 1;
        yield `metric_${read} 1`;
      }
    }
    expect(await parsePrometheusText(endless())).toHaveLength(1000);
    expect(read).toBe(1000);
  });
});

describe("scrapeDueTargets", () => {
  it("logs why a scrape failed, without the target's URL", async () => {
    const url = "http://exporter.internal/metrics?token=secret";
    const target = (id: string) => ({
      id,
      projectId: "p",
      config: { url, frequency: 60, prefixes: [] },
    });
    spyOn(appServiceDAO, "claimDueScrapes")
      .mockResolvedValueOnce([target("a"), target("b"), target("c")])
      .mockResolvedValue([]);
    spyOn(egress, "fetchEgress")
      .mockResolvedValueOnce(new Response("down", { status: 500 }))
      .mockRejectedValueOnce(new Error("egress denied: invalid URL"))
      .mockResolvedValueOnce(
        new Response("x".repeat(70_000), { status: 200 }),
      );
    const logged = spyOn(console, "error").mockImplementation(() => {});

    await scrapeDueTargets();

    expect(logged.mock.calls.map((call) => call.join(" "))).toEqual([
      "[metrics] scrape failed for a: HTTP 500",
      "[metrics] scrape failed for b: egress denied: invalid URL",
      "[metrics] scrape failed for c: scrape line too long",
    ]);
  });
});

describe("egress guard", () => {
  it("denies dangerous IP literals", async () => {
    for (const raw of [
      "http://169.254.169.254/latest/meta-data/",
      "http://169.254.169.254:80/",
      "http://[::ffff:169.254.169.254]/",
      "http://224.0.0.1/",
      "http://0.0.0.0/",
      "http://[::]/",
      "http://[ff02::1]/",
      "http://[fe80::1]/",
      "http://255.255.255.255/",
      "http://[::ffff:224.0.0.1]/",
      "ftp://example.com/x",
    ]) {
      expect(isDisallowedLiteral(raw)).toBe(true);
      await expect(assertSafeEgressUrl(raw)).rejects.toThrow("egress denied");
    }
  });

  it("allows loopback, private and public literals", async () => {
    for (const raw of [
      "http://127.0.0.1/",
      "http://10.0.0.5/",
      "http://192.168.1.1/",
      "http://[::1]/",
      "http://8.8.8.8/",
      "http://[::ffff:10.0.0.5]/",
    ]) {
      expect(isDisallowedLiteral(raw)).toBe(false);
      // Literals need no DNS, so this stays offline-safe.
      expect((await assertSafeEgressUrl(raw)).hostname).toContain(
        raw.includes("[") ? "::" : raw.split("/")[2]!.split(":")[0]!,
      );
    }
  });

  it("fails closed on unresolvable hosts", async () => {
    await expect(
      assertSafeEgressUrl("http://nonexistent.invalid/"),
    ).rejects.toThrow("could not be resolved");
  });

  it("refuses redirects into denied ranges", async () => {
    const server = Bun.serve({
      port: 0,
      fetch: () => Response.redirect("http://169.254.169.254/", 302),
    });
    try {
      await expect(
        fetchEgress(`http://127.0.0.1:${server.port}/`),
      ).rejects.toThrow("disallowed");
    } finally {
      server.stop();
    }
  });

  it("fetches allowed targets", async () => {
    const server = Bun.serve({
      port: 0,
      fetch: () => new Response("ok"),
    });
    try {
      const response = await fetchEgress(`http://127.0.0.1:${server.port}/`);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("ok");
    } finally {
      server.stop();
    }
  });
});

describe("log regex gate", () => {
  it("accepts safe patterns", async () => {
    expect(checkLogRegex("(?<msg>.*)")).toBeNull();
    expect(checkLogRegex("^(?<ts>\\S+) (?<level>\\w+) (?<msg>.*)$")).toBeNull();
  });

  it("rejects invalid and overlong patterns", async () => {
    expect(checkLogRegex("(?<msg>")).not.toBeNull();
    expect(checkLogRegex(`(?<m>${"a".repeat(300)})`)).toContain("exceeds");
  });

  it("rejects lookarounds, which the linear-time engine lacks", async () => {
    expect(checkLogRegex("(?<msg>a(?=b))")).toContain("not supported");
  });

  // JS RegExp backtracks exponentially on these; the engine matches linearly.
  it("runs catastrophic-backtracking patterns in linear time", async () => {
    for (const pattern of ["(?<m>(b+)+)$", "(?<m>(x+x+)+)y"]) {
      expect(checkLogRegex(pattern)).toBeNull();
      const started = performance.now();
      expect(
        parseInput(`${"b".repeat(50_000)}!`, "regex", pattern),
      ).toHaveProperty("error");
      expect(performance.now() - started).toBeLessThan(500);
    }
  });

  it("parses named groups and skips unmatched optional ones", async () => {
    expect(
      parseInput(
        "GET 200",
        "regex",
        "(?<method>\\w+) (?<code>\\d+)(?<x> extra)?",
      ),
    ).toEqual({ fields: { method: "GET", code: "200" } });
    expect(parseInput("x", "regex", "x")).toEqual({
      error: "Invalid pattern: add named groups like (?<msg>.*)",
    });
  });
});

describe("ClickHouse parameter composition", () => {
  it("merges fragments and rejects duplicate names", () => {
    expect(raw("x", { a: 1 })).toEqual({ sql: "x", params: { a: 1 } });
    expect(mergeParams([{ a: 1 }, { b: 2 }])).toEqual({ a: 1, b: 2 });
    expect(() => mergeParams([{ a: 1 }, { a: 2 }])).toThrow("duplicate");
    expect(where([])).toEqual({ sql: "", params: {} });
    expect(where([false, undefined, null])).toEqual({ sql: "", params: {} });
    expect(where([raw("a = {a}", { a: 1 }), raw("b = {b}", { b: 2 })])).toEqual(
      { sql: "WHERE a = {a} AND b = {b}", params: { a: 1, b: 2 } },
    );
  });
});
