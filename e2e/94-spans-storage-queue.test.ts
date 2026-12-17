import { afterAll, beforeAll, expect, it } from "bun:test";
import { observability } from "../backend/observability";
import { Bucket } from "../backend/nats-bucket";
import { listener } from "./self-tracking";
import { ADMIN_HEADERS, startTestServer, waitFor, type TestServer } from "./test-helpers";

let server: TestServer;
beforeAll(async () => {
  server = await startTestServer();
});
afterAll(() => server.stop());

async function transactionNamed(name: string, before: number) {
  await observability.flush();
  return (await waitFor(
    async () => listener.transactions().slice(before).find((candidate) => candidate.name === name),
    (found) => found !== undefined,
  ))!;
}

it("puts an S3 call in the request's trace", async () => {
  const before = listener.transactions().length;
  await fetch(`${server.baseUrl}/api/apps/${server.appId}/replays/${crypto.randomUUID()}`, { headers: ADMIN_HEADERS });
  const transaction = await transactionNamed("GET /api/apps/:appId/replays/:replayId", before);
  const calls = transaction.spans.filter((span) => span.op === "storage");
  expect(calls.length).toBeGreaterThan(0);
  expect(calls.every((span) => span.data["storage.system"] === "s3" && span.traceId === transaction.traceId)).toBe(true);
  expect(calls.map((span) => span.description)).toContain("S3 list");
});

it("puts a NATS publish awaited inside a request in its trace, named without ids", async () => {
  const bucket = new Bucket(async () => {});
  const before = listener.transactions().length;
  await observability.traceRequest(new Request("http://localhost/api/publish-probe"), async () => {
    await bucket.push("events.project-id.app-id", { a: 1 });
    return new Response("ok");
  });
  const transaction = await transactionNamed("GET /api/publish-probe", before);
  const [publish] = transaction.spans.filter((span) => span.op === "queue.publish");
  expect(publish?.description).toBe("publish events");
  expect(publish?.data["messaging.system"]).toBe("nats");
  expect(publish?.traceId).toBe(transaction.traceId);
  await bucket.stop();
});

it("creates no transaction for a publish outside a request", async () => {
  const bucket = new Bucket(async () => {});
  const before = listener.transactions().length;
  await bucket.push("events.project-id.app-id", { a: 1 });
  await observability.flush();
  expect(listener.transactions().slice(before)).toEqual([]);
  await bucket.stop();
});
