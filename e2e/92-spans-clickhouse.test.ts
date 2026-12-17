import { afterAll, beforeAll, expect, it } from "bun:test";
import { observability } from "../backend/observability";
import { listener } from "./self-tracking";
import { ADMIN_HEADERS, startTestServer, waitFor, type TestServer } from "./test-helpers";

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
});
afterAll(() => server.stop());

it("puts a ClickHouse query in the request's trace", async () => {
  const before = listener.transactions().length;
  await fetch(`${server.baseUrl}/api/apps/${server.appId}/events`, { headers: ADMIN_HEADERS });
  await observability.flush();
  const transaction = await waitFor(
    async () => listener.transactions().slice(before).find((candidate) => candidate.name === "GET /api/apps/:appId/events"),
    (found) => found !== undefined,
  );
  const queries = transaction!.spans.filter((span) => span.data["db.system"] === "clickhouse");
  expect(queries.length).toBeGreaterThan(0);
  expect(queries.every((span) => span.op === "db" && span.traceId === transaction!.traceId)).toBe(true);
  expect(queries[0]?.description).toContain("events");
});
