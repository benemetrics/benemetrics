import { afterEach, expect, it } from "bun:test";
import { startCaptureListener } from "../../e2e/capture-listener";

let listener: ReturnType<typeof startCaptureListener>;
afterEach(() => listener.stop());

const envelope = (...items: [object, object][]) =>
  [JSON.stringify({ event_id: "1" }), ...items.flatMap(([header, payload]) => [JSON.stringify(header), JSON.stringify(payload)])].join("\n");

const post = (body: string) =>
  fetch(`${listener.dsn.replace("e2e@", "")}/api/1/envelope/`, { method: "POST", body });

it("parses envelopes posted by an SDK", async () => {
  listener = startCaptureListener();
  await post(
    envelope(
      [
        { type: "transaction" },
        {
          type: "transaction",
          transaction: "GET /api/apps/:id",
          start_timestamp: 100,
          timestamp: 100.25,
          contexts: { trace: { trace_id: "a".repeat(32), span_id: "b".repeat(16), status: "ok", op: "http.server" } },
          spans: [
            {
              op: "db",
              description: "select 1",
              span_id: "c".repeat(16),
              data: { "db.system": "postgresql" },
              parent_span_id: "b".repeat(16),
              trace_id: "a".repeat(32),
              start_timestamp: 100.05,
              timestamp: 100.1,
            },
          ],
        },
      ],
      [
        { type: "event" },
        {
          exception: { values: [{ value: "boom" }] },
          contexts: { trace: { trace_id: "a".repeat(32) } },
        },
      ],
    ),
  );
  const [transaction] = listener.transactions();
  expect(transaction?.name).toBe("GET /api/apps/:id");
  expect(transaction?.traceId).toBe("a".repeat(32));
  expect(transaction?.durationMs).toBeCloseTo(250, 0);
  expect(transaction?.spanId).toBe("b".repeat(16));
  expect(transaction?.op).toBe("http.server");
  expect(transaction?.spans[0]).toMatchObject({
    op: "db",
    description: "select 1",
    traceId: "a".repeat(32),
    spanId: "c".repeat(16),
    parentSpanId: "b".repeat(16),
    data: { "db.system": "postgresql" },
  });
  expect(transaction?.spans[0]?.durationMs).toBeCloseTo(50, 0);
  expect(listener.errors()).toEqual([{ message: "boom", traceId: "a".repeat(32) }]);
});

it("answers a browser preflight", async () => {
  listener = startCaptureListener();
  const url = `${listener.dsn.replace("e2e@", "")}/api/1/envelope/`;
  const preflight = await fetch(url, { method: "OPTIONS" });
  expect(preflight.ok).toBe(true);
  expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
  const allowed = preflight.headers.get("access-control-allow-headers") ?? "";
  expect(allowed).toContain("x-sentry-auth");
  expect(allowed).toContain("content-type");
  const posted = await fetch(url, { method: "POST", body: envelope() });
  expect(posted.headers.get("access-control-allow-origin")).toBe("*");
});
