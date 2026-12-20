import { afterAll, beforeAll, expect, it } from "bun:test";
import { observability } from "../backend/observability";
import { listener } from "./self-tracking";
import { ADMIN_HEADERS, startTestServer, waitFor, type TestServer } from "./test-helpers";

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
});
afterAll(() => server.stop());

async function traced(name: string, request: () => Promise<Response>) {
  const before = listener.transactions().length;
  const response = await request();
  await observability.flush();
  const transaction = await waitFor(
    async () => listener.transactions().slice(before).find((candidate) => candidate.name === name),
    (found) => found !== undefined,
  );
  return { response, transaction: transaction! };
}

it("puts a Postgres query in the request's trace", async () => {
  const { transaction } = await traced("GET /api/projects/", () => fetch(`${server.baseUrl}/api/projects`, { headers: ADMIN_HEADERS }));
  const queries = transaction.spans.filter((span) => span.op === "db");
  expect(queries.length).toBeGreaterThan(0);
  expect(queries.every((span) => span.traceId === transaction.traceId)).toBe(true);
});

it("nests a Postgres transaction's queries under its span", async () => {
  const connection = (await (
    await fetch(`${server.baseUrl}/api/settings/alert-connections`, {
      method: "POST",
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ name: "spans", type: "webhook", secrets: { url: "http://localhost:9999/hook" } }),
    })
  ).json()) as { id: string };
  const created = await fetch(`${server.baseUrl}/api/projects/${server.projectId}/channels`, {
    method: "POST",
    headers: ADMIN_HEADERS,
    body: JSON.stringify({ name: "spans", connectionId: connection.id }),
  });
  const { id } = (await created.json()) as { id: string };
  const { transaction } = await traced("DELETE /api/projects/:projectId/channels/:channelId", () =>
    fetch(`${server.baseUrl}/api/projects/${server.projectId}/channels/${id}`, { method: "DELETE", headers: ADMIN_HEADERS }),
  );
  const block = transaction.spans.find((span) => span.op === "db.transaction");
  expect(block).toBeDefined();
  expect(transaction.spans.some((span) => span.op === "db" && span.parentSpanId === block?.spanId)).toBe(true);
});
