/**
 * Unit coverage for the envelope/OTLP/span conversion helpers. These are
 * pure transformations; the HTTP tests only exercise a few shapes.
 */
import { describe, it, expect, mock } from "bun:test";
import { convertSpanToTransaction } from "../domain/ingest";
import { convertOtlpToEnvelopes } from "../domain/otlp-convert";
import {
  extractEventId,
  extractRelease,
  normalizeTransactionPayload,
  parseEnvelope,
  parseStoredEnvelope,
} from "../domain/envelope";
import type { ItemHeader } from "../protocol/item-header";

const header: ItemHeader = {
  type: "span",
  content_type: "application/json",
  length: 0,
};

describe("convertSpanToTransaction", () => {
  it("converts a span segment with children and measurements", () => {
    const result = convertSpanToTransaction(header, {
      version: 2,
      items: [
        {
          is_segment: true,
          name: "GET /x",
          span_id: "span-1",
          trace_id: "trace-1",
          parent_span_id: "parent-1",
          start_timestamp: 10,
          end_timestamp: 15,
          status: "ok",
          attributes: {
            "sentry.op": { value: "http.server" },
            "sentry.measurement.lcp": { value: 1.5 },
          },
          measurements: { fcp: 2 },
        },
        {
          span_id: "child-1",
          parent_span_id: "span-1",
          name: "db",
          op: "db.query",
          start_timestamp: 11,
          end_timestamp: 12,
          status: "ok",
        },
      ],
    });

    expect(result.header.type).toBe("transaction");
    expect(result.payload).toMatchObject({
      transaction: "GET /x",
      event_id: "span-1",
      trace_id: "trace-1",
      span_id: "span-1",
      op: "http.server",
      duration: 5,
      measurements: {
        lcp: { value: 1.5 },
        fcp: { value: 2 },
      },
    });
    expect((result.payload as { spans: unknown[] }).spans).toHaveLength(1);
    expect((result.payload as { contexts: unknown }).contexts).toMatchObject({
      trace: { parent_span_id: "parent-1" },
    });
  });

  it("passes through non-v2 or empty payloads", () => {
    const payload = { version: 1 };
    expect(convertSpanToTransaction(header, payload).payload).toBe(payload);
    expect(
      convertSpanToTransaction(header, { version: 2, items: [] }).payload,
    ).toEqual({ version: 2, items: [] });
    expect(
      convertSpanToTransaction(header, { version: 2, items: [] }).header.type,
    ).toBe("span");
  });
});

describe("convertOtlpToEnvelopes", () => {
  it("converts spans into transaction envelopes: none for an empty request, one per trace with timing, nesting and an error status, a random event id for an unusable one, and missing ids and non-numeric timestamps tolerated", () => {
    {
      expect(convertOtlpToEnvelopes({ resourceSpans: [] })).toEqual([]);
    }
    {
      mock.clearAllMocks();
      const raw = JSON.stringify({
        resourceSpans: [
          {
            resource: {
              attributes: [
                { key: "service.name", value: { stringValue: "api" } },
                { key: "sentry.measurement.lcp", value: { doubleValue: 2.5 } },
              ],
            },
            scopeSpans: [
              {
                spans: [
                  {
                    traceId: "trace-1",
                    spanId: "root",
                    name: "GET /x",
                    kind: 2,
                    startTimeUnixNano: "1700000000000000000",
                    endTimeUnixNano: "1700000001000000000",
                    status: { code: 1 },
                    attributes: [
                      { key: "http.method", value: { stringValue: "GET" } },
                      {
                        key: "sentry.measurement.lcp",
                        value: { doubleValue: 3 },
                      },
                    ],
                  },
                  {
                    traceId: "trace-1",
                    spanId: "child",
                    parentSpanId: "root",
                    name: "db",
                    kind: 3,
                    status: { code: 2 },
                  },
                ],
              },
            ],
          },
        ],
      });

      const envelopes = convertOtlpToEnvelopes(JSON.parse(raw));
      expect(envelopes).toHaveLength(1);
      const envelope = envelopes![0]!;
      expect(envelope.header.event_id).toBe("root");
      expect(Object.keys(envelope).sort()).toEqual(["header", "items"]);
      expect(envelope.items).toHaveLength(1);
      expect(envelope.items[0]!.header.type).toBe("transaction");
      const transaction = envelope.items[0]!.payload as Record<string, unknown>;
      expect(transaction).toMatchObject({
        transaction: "GET /x",
        event_id: "root",
        trace_id: "trace-1",
        op: "server",
        status: "ok",
        tags: { "service.name": "api", "http.method": "GET" },
        measurements: { lcp: { value: 3 } },
      });
      expect(transaction.spans).toHaveLength(1);
    }
    {
      mock.clearAllMocks();
      const span = (extra: Record<string, unknown>) => ({
        traceId: "trace-1",
        name: "GET /api/orders",
        kind: 2,
        startTimeUnixNano: "1700000000000000000",
        endTimeUnixNano: "1700000000150000000",
        ...extra,
      });
      const envelopes = convertOtlpToEnvelopes({
        resourceSpans: [
          {
            scopeSpans: [
              {
                spans: [
                  span({
                    spanId: "root",
                    status: { code: 2, message: "internal error" },
                  }),
                  span({
                    spanId: "child",
                    parentSpanId: "root",
                    name: "SELECT orders",
                    kind: 3,
                  }),
                  span({ traceId: "trace-2", spanId: "other" }),
                ],
              },
            ],
          },
        ],
      });

      expect(envelopes.map(({ header }) => header.event_id)).toEqual(["root", "other"]);
      const transaction = envelopes[0]!.items[0]!.payload as {
        duration: number;
        spans: unknown[];
      };
      expect(transaction).toMatchObject({
        status: "error",
        start_timestamp: 1700000000,
        contexts: { trace: { trace_id: "trace-1", status: "error" } },
        spans: [{ name: "SELECT orders", parent_span_id: "root", op: "client" }],
      });
      expect(transaction.duration).toBeCloseTo(0.15);
    }
    {
      mock.clearAllMocks();
      for (const spanId of [12345, "x".repeat(65)]) {
        const [envelope] = convertOtlpToEnvelopes({
          resourceSpans: [
            { scopeSpans: [{ spans: [{ traceId: "t", spanId }] }] },
          ],
        } as never);
        expect(envelope!.header.event_id).toMatch(/^[0-9a-f]{16}$/);
      }
    }
    {
      mock.clearAllMocks();
      const envelopes = convertOtlpToEnvelopes({
        resourceSpans: [
          {
            scopeSpans: [
              {
                spans: [
                  {
                    name: "",
                    startTimeUnixNano: "not-a-number",
                    endTimeUnixNano: "123",
                    status: {},
                  },
                ],
              },
            ],
          },
        ],
      });
      expect(envelopes).toHaveLength(1);
      const transaction = envelopes![0]!.items[0]!.payload as Record<
        string,
        unknown
      >;
      expect(transaction.transaction).toBe("unknown");
      expect(transaction.op).toBe("internal");
      expect(transaction.status).toBe("unknown");
    }
  });
});

describe("envelope parsing branches", () => {
  it("parses zero-length placeholders and header/payload edge cases, extracts ids, items and releases", () => {
    {
      // Header only.
      expect(parseEnvelope('{"event_id":"x"}')?.items).toEqual([]);
      // A zero-length item followed by its payload line.
      expect(
        parseEnvelope(
          '{"event_id":"x"}\n{"type":"event","length":0}\n{"event_id":"x"}',
        )?.items,
      ).toHaveLength(1);
      // A zero-length item followed by the next item header: the empty item is skipped.
      expect(
        parseEnvelope(
          '{"event_id":"x"}\n{"type":"event","length":0}\n{"type":"event","length":2}\n{}',
        )?.items,
      ).toHaveLength(1);
      // A declared length that is not JSON falls back to the full line.
      expect(
        parseEnvelope('{"event_id":"x"}\n{"type":"event","length":3}\n{"a":1}')
          ?.items[0]!.payload,
      ).toEqual({ a: 1 });
      // A trailing zero-length item without a payload line is dropped.
      expect(
        parseEnvelope('{"event_id":"x"}\n{"type":"attachment","length":0}')
          ?.items,
      ).toEqual([]);
      // Invalid header JSON is a null envelope.
      expect(parseEnvelope("not json")).toBeNull();
      expect(parseEnvelope("")).toBeNull();
    }
    {
      mock.clearAllMocks();
      const parsed = {
        header: {},
        items: [
          {
            header: {
              type: "transaction" as const,
              content_type: "application/json",
              length: 0,
            },
            payload: { event_id: "event-1", release: "1.0.0" },
          },
        ],
      };
      expect(extractEventId(parsed)).toBe("event-1");
      expect(extractRelease(parsed)).toBe("1.0.0");
      // A span's id is its span_id, never the shared trace_id.
      expect(
        extractEventId(
          parseEnvelope(
            '{"trace_id":"trace-1"}\n{"type":"span"}\n{"span_id":"span-1","trace_id":"trace-1"}',
          )!,
        ),
      ).toBe("span-1");
      expect(
        parseStoredEnvelope({ envelopeHeader: "bad", envelopeItems: "x" }),
      ).toBeNull();
    }
  });

  it("normalizes measurements from trace data", () => {
    const payload = {
      contexts: {
        trace: {
          trace_id: "t",
          status: "ok",
          data: {
            "sentry.measurement.lcp": 4,
            ignored: 1,
            "sentry.measurement.bad": "no",
          },
        },
      },
      measurements: {
        fcp: "2.5",
        ignored: "x",
        object: { value: 3 },
      },
    };
    const normalized = normalizeTransactionPayload(payload) as Record<
      string,
      unknown
    >;
    expect(normalized.trace_id).toBe("t");
    expect(normalized.status).toBe("ok");
    expect(normalized.measurements).toEqual({
      fcp: { value: 2.5 },
      object: { value: 3 },
    });

    // trace.data is the fallback when the payload has no measurements.
    const derived = normalizeTransactionPayload({
      contexts: {
        trace: { data: { "sentry.measurement.lcp": 4, other: 1 } },
      },
    }) as Record<string, unknown>;
    expect(derived.measurements).toEqual({ lcp: { value: 4 } });
    expect(normalizeTransactionPayload(null)).toBeNull();
  });
});
