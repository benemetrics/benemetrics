import { describe, expect, it, mock } from "bun:test";
import { decodeOtlpTraces } from "../domain/otlp-ingest";
import { decodeTraceRequest } from "../protocol/otlp-proto";
import {
  arrayValue,
  boolValue,
  doubleValue,
  fixed64,
  intValue,
  keyValue,
  kvlistValue,
  len,
  num,
  stringValue,
} from "./otlp-wire";

const traceId = Buffer.from("0af7651916cd43dd8448eb211c80319c", "hex");
const spanId = Buffer.from("b7ad6b7169203331", "hex");
const parentId = Buffer.from("00f067aa0ba902b7", "hex");

const span = Buffer.concat([
  len(1, traceId),
  len(2, spanId),
  len(4, parentId),
  len(5, "chat gpt-4o"),
  num(6, 3),
  fixed64(7, 1700000000000000000n),
  fixed64(8, 1700000000150000000n),
  len(9, keyValue("gen_ai.request.model", stringValue("gpt-4o"))),
  len(9, keyValue("gen_ai.usage.input_tokens", intValue(120))),
  len(9, keyValue("gen_ai.request.temperature", doubleValue(0.5))),
  len(9, keyValue("gen_ai.request.stream", boolValue(true))),
  len(
    11,
    Buffer.concat([
      fixed64(1, 1700000000050000000n),
      len(2, "feature_flag.evaluation"),
      len(3, keyValue("feature_flag.key", stringValue("new-prompt"))),
    ]),
  ),
  len(15, Buffer.concat([len(2, "boom"), num(3, 2)])),
]);

const request = len(
  1,
  Buffer.concat([
    len(1, len(1, keyValue("service.name", stringValue("checkout")))),
    len(2, Buffer.concat([len(1, len(1, "scope")), len(2, span)])),
  ]),
);

describe("decodeTraceRequest", () => {
  it("stops at the span count it is given, before building the rest", () => {
    const emptySpans = len(
      1,
      len(2, Buffer.concat(Array.from({ length: 4 }, () => len(2, Buffer.alloc(0))))),
    );
    expect(decodeTraceRequest(emptySpans, 4).resourceSpans![0]!.scopeSpans![0]!.spans).toHaveLength(4);
    expect(() => decodeTraceRequest(emptySpans, 3)).toThrow(RangeError);
  });

  it("answers 413 past the span limit and 400 for a payload it cannot decode", () => {
    const failure = (bytes: Uint8Array) => {
      try {
        decodeOtlpTraces(bytes);
      } catch (error) {
        return error;
      }
    };
    const emptySpans = len(1, len(2, len(2, Buffer.alloc(0))));
    process.env.INGEST_MAX_OTLP_SPANS = "0";
    try {
      expect(failure(emptySpans)).toMatchObject({ code: 413 });
    } finally {
      delete process.env.INGEST_MAX_OTLP_SPANS;
    }
    expect(failure(emptySpans)).toBeUndefined();
    expect(failure(request.subarray(0, 30))).toMatchObject({ code: 400 });
  });

  it("decodes a trace request into the OTLP/JSON shape", () => {
    expect(decodeTraceRequest(request)).toEqual({
      resourceSpans: [
        {
          resource: {
            attributes: [
              { key: "service.name", value: { stringValue: "checkout" } },
            ],
          },
          scopeSpans: [
            {
              scope: { name: "scope" },
              spans: [
                {
                  traceId: "0af7651916cd43dd8448eb211c80319c",
                  spanId: "b7ad6b7169203331",
                  parentSpanId: "00f067aa0ba902b7",
                  name: "chat gpt-4o",
                  kind: 3,
                  startTimeUnixNano: "1700000000000000000",
                  endTimeUnixNano: "1700000000150000000",
                  attributes: [
                    {
                      key: "gen_ai.request.model",
                      value: { stringValue: "gpt-4o" },
                    },
                    {
                      key: "gen_ai.usage.input_tokens",
                      value: { intValue: "120" },
                    },
                    {
                      key: "gen_ai.request.temperature",
                      value: { doubleValue: 0.5 },
                    },
                    {
                      key: "gen_ai.request.stream",
                      value: { boolValue: true },
                    },
                  ],
                  events: [
                    {
                      name: "feature_flag.evaluation",
                      timeUnixNano: "1700000000050000000",
                      attributes: [
                        {
                          key: "feature_flag.key",
                          value: { stringValue: "new-prompt" },
                        },
                      ],
                    },
                  ],
                  status: { message: "boom", code: 2 },
                },
              ],
            },
          ],
        },
      ],
    });
  });

  it("decodes nested array and map values and negative integers, skips fields it does not know, and rejects a truncated message", () => {
    {
      const value = kvlistValue(
        keyValue("list", arrayValue(stringValue("a"), intValue(-2))),
      );
      const message = len(1, len(2, len(2, len(9, keyValue("messages", value)))));
      const [decoded] =
        decodeTraceRequest(message).resourceSpans?.[0]?.scopeSpans?.[0]?.spans ??
        [];
      expect(decoded?.attributes).toEqual([
        {
          key: "messages",
          value: {
            kvlistValue: {
              values: [
                {
                  key: "list",
                  value: {
                    arrayValue: {
                      values: [{ stringValue: "a" }, { intValue: "-2" }],
                    },
                  },
                },
              ],
            },
          },
        },
      ]);
    }
    {
      mock.clearAllMocks();
      const withUnknown = Buffer.concat([num(99, 7), request, len(98, "x")]);
      expect(
        decodeTraceRequest(withUnknown).resourceSpans?.[0]?.scopeSpans?.[0]
          ?.spans?.[0]?.name,
      ).toBe("chat gpt-4o");
    }
    {
      mock.clearAllMocks();
      expect(() => decodeTraceRequest(request.subarray(0, 30))).toThrow();
    }
  });
});
