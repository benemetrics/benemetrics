import { afterAll, beforeAll, expect, it } from "bun:test";
import { observability } from "../backend/observability";
import { listener } from "./self-tracking";
import {
  ADMIN_JWT, primeSession, startTestServer, waitFor,
  type TestServer,
} from "./test-helpers";

let server: TestServer;
let view: Bun.WebView;
beforeAll(async () => {
  server = await startTestServer();
  view = new Bun.WebView({ backend: "chrome", width: 1280, height: 900 });
  await primeSession(view, server.baseUrl, ADMIN_JWT);
  await view.navigate(`${server.baseUrl}/projects/${server.projectId}/apps/${server.appId}/events`);
}, 60000);
afterAll(async () => {
  await view?.close();
  server?.stop();
});

it("sends the SPA's pageload transaction, and its API calls join the backend's trace", async () => {
  const pageload = await waitFor(
    async () => listener.transactions().find((transaction) => transaction.op === "pageload"),
    (found) => found !== undefined,
    20000,
  );
  await observability.flush();
  const backend = listener.transactions().filter(
    (transaction) => transaction.op === "http.server" && transaction.traceId === pageload!.traceId,
  );
  expect(backend.some((transaction) => transaction.name.startsWith("GET /api/"))).toBe(true);
}, 60000);
