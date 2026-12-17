import { afterAll, beforeAll, expect, it } from "bun:test";
import { redis } from "bun";
import { observability } from "../backend/observability";
import { listener } from "./self-tracking";
import { ADMIN_HEADERS, startTestServer, waitFor, type TestServer } from "./test-helpers";

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
});
afterAll(() => server.stop());

async function appEvents() {
  const before = listener.transactions().length;
  await fetch(`${server.baseUrl}/api/apps/${server.appId}/events`, { headers: ADMIN_HEADERS });
  await observability.flush();
  const transaction = await waitFor(
    async () => listener.transactions().slice(before).find((candidate) => candidate.name === "GET /api/apps/:appId/events"),
    (found) => found !== undefined,
  );
  return transaction!;
}

it("shows a cache miss with its database load nested inside", async () => {
  await redis.flushdb();
  const transaction = await appEvents();
  const misses = transaction.spans.filter((span) => span.op === "cache.get" && span.data["cache.hit"] === false);
  expect(misses.length).toBeGreaterThan(0);
  expect(
    misses.some((miss) => transaction.spans.some((span) => span.op === "db" && span.parentSpanId === miss.spanId)),
  ).toBe(true);
  expect(misses.every((span) => span.traceId === transaction.traceId)).toBe(true);
});

it("shows a cache hit with nothing nested inside", async () => {
  await appEvents();
  const transaction = await appEvents();
  const hits = transaction.spans.filter((span) => span.op === "cache.get" && span.data["cache.hit"] === true);
  expect(hits.length).toBeGreaterThan(0);
  expect(hits.every((hit) => !transaction.spans.some((span) => span.parentSpanId === hit.spanId))).toBe(true);
});
