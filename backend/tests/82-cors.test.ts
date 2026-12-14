/**
 * Integration: the origins a frontend app allows reach the browser as CORS
 * headers on the answers, through the real cache: a saved list applies at
 * once, a changed one replaces the cached app, and the SSE stream carries
 * them too. Every preflight is answered, whatever the origin.
 */

import { beforeAll, expect, it } from "bun:test";
import {
  handleFetch as fetch,
  makeApiRequest,
  startTestApp,
  TEST_ORIGIN,
  type TestApp,
} from "./test-helpers";

const admin = makeApiRequest(() => TEST_ORIGIN);
const shop = "https://shop.example";
let app: TestApp;

beforeAll(async () => {
  app = await startTestApp();
});

const storeUrl = () => `${TEST_ORIGIN}/api/${app.appId}/store/?sentry_key=${app.publicKey}`;

const post = (origin: string) =>
  fetch(storeUrl(), {
    method: "POST",
    headers: { origin },
    body: JSON.stringify({ message: "cors" }),
  });

const setOrigins = (allowedOrigins: string[]) =>
  admin("PATCH", `/api/apps/${app.appId}`, { name: "E2E App", allowedOrigins });

it("answers every preflight, without a key and from any origin", async () => {
  for (const url of [storeUrl(), `${TEST_ORIGIN}/api/${app.appId}/store/`]) {
    const response = await fetch(url, {
      method: "OPTIONS",
      headers: {
        origin: "https://anywhere.example",
        "access-control-request-method": "POST",
        "access-control-request-headers": "content-type",
      },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("access-control-allow-headers")).toBe("content-type");
  }
});

it("lets a browser read the answer only from an origin the app lists, and follows the list", async () => {
  expect((await post(shop)).headers.get("access-control-allow-origin")).toBeNull();

  expect((await setOrigins([shop])).status).toBe(200);
  const allowed = await post(shop);
  expect(allowed.status).toBe(200);
  expect(allowed.headers.get("access-control-allow-origin")).toBe(shop);
  expect((await post("https://evil.example")).headers.get("access-control-allow-origin")).toBeNull();

  expect((await setOrigins(["https://other.example"])).status).toBe(200);
  expect((await post(shop)).headers.get("access-control-allow-origin")).toBeNull();
  expect((await post("https://other.example")).headers.get("access-control-allow-origin")).toBe(
    "https://other.example",
  );
});

it("sends the headers with the flag change stream", async () => {
  await setOrigins([shop]);
  const stream = await fetch(`${TEST_ORIGIN}/ofrep/v1/events?sentry_key=${app.publicKey}`, {
    headers: { origin: shop },
  });
  expect(stream.status).toBe(200);
  expect(stream.headers.get("access-control-allow-origin")).toBe(shop);
  await stream.body?.cancel();
});

it("keeps allowed origins to frontend apps (400)", async () => {
  const backend = await startTestApp("backend");
  const response = await admin("PATCH", `/api/apps/${backend.appId}`, {
    name: "E2E App",
    allowedOrigins: [shop],
  });
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: "Only frontend apps have allowed origins" });
});
