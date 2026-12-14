import { afterEach, expect, it, spyOn } from "bun:test";
import { appDAO } from "db/dao/apps";
import { featureFlagDAO } from "db/dao/feature-flags";
import { events, metrics } from "../nats";
import { api } from "../api";

const key = "0".repeat(32);
const shop = "https://shop.example";

const frontendApp = (allowedOrigins: string[], platform = "frontend") =>
  spyOn(appDAO, "findByPublicKey").mockResolvedValue({
    id: "0190f5a0-0000-7000-8000-00000000000a",
    projectId: "0190f5a0-0000-7000-8000-000000000001",
    platform,
    publicKey: key,
    logConfig: null,
    allowedOrigins,
  } as never);

afterEach(() => {
  spyOn(appDAO, "findByPublicKey").mockRestore();
  spyOn(featureFlagDAO, "servingConfig").mockRestore();
});

const publicPaths = [
  "/api/1/envelope/",
  "/api/1/store/",
  "/api/1/logs",
  "/api/1/otlp/v1/traces",
  "/api/benemetrics/flags/track",
  "/ofrep/v1/evaluate/flags",
  "/ofrep/v1/evaluate/flags/some-key",
  "/ofrep/v1/events",
];

const preflight = (
  path: string,
  origin = shop,
  query = `?sentry_key=${key}`,
  requestHeaders = "content-type, authorization",
) =>
  api.handle(
    new Request(`http://unit${path}${query}`, {
      method: "OPTIONS",
      headers: {
        origin,
        "access-control-request-method": "POST",
        "access-control-request-headers": requestHeaders,
      },
    }),
  );

it("answers a preflight of an allowed origin on every public route, echoing the requested headers", async () => {
  frontendApp([shop, "http://localhost:3000"]);
  for (const path of publicPaths) {
    const response = await preflight(path, shop, `?sentry_key=${key}`, "content-type, x-custom");
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe(shop);
    expect(response.headers.get("vary")).toBe("origin");
    expect(response.headers.get("access-control-allow-methods")).toBe("GET, POST, OPTIONS");
    expect(response.headers.get("access-control-allow-headers")).toBe("content-type, x-custom");
    expect(response.headers.get("access-control-max-age")).toBe("86400");
    expect(response.headers.get("access-control-allow-credentials")).toBeNull();
  }
  const other = await preflight("/api/1/store/", "http://localhost:3000");
  expect(other.headers.get("access-control-allow-origin")).toBe("http://localhost:3000");
});

it("gives a browser nothing unless the app lists its origin", async () => {
  frontendApp([shop]);
  for (const response of [
    await preflight("/api/1/store/", "https://evil.example"),
    await preflight("/api/1/store/", shop, ""),
    await preflight("/api/1/store/", shop, "?sentry_key=nope"),
  ]) {
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
    expect(response.headers.get("access-control-allow-methods")).toBeNull();
  }

  frontendApp([]);
  expect((await preflight("/api/1/store/")).headers.get("access-control-allow-origin")).toBeNull();
});

it("lets an allowed origin read the answer to a request, an error included", async () => {
  frontendApp([shop]);
  spyOn(events, "push").mockReturnValue(undefined as never);
  spyOn(metrics, "push").mockReturnValue(undefined as never);
  const post = (origin: string, query: string) =>
    api.handle(
      new Request(`http://unit/api/1/store/${query}`, {
        method: "POST",
        body: '{"message":"hi"}',
        headers: { origin },
      }),
    );

  const ok = await post(shop, `?sentry_key=${key}`);
  expect(ok.status).toBe(200);
  expect(ok.headers.get("access-control-allow-origin")).toBe(shop);
  expect(ok.headers.get("access-control-expose-headers")).toBe("*");

  const failed = await api.handle(
    new Request(`http://unit/api/1/store/?sentry_key=${key}`, {
      method: "POST",
      body: "[]",
      headers: { origin: shop },
    }),
  );
  expect(failed.status).toBe(400);
  expect(failed.headers.get("access-control-allow-origin")).toBe(shop);

  const foreign = await post("https://evil.example", `?sentry_key=${key}`);
  expect(foreign.headers.get("access-control-allow-origin")).toBeNull();
  const noOrigin = await api.handle(
    new Request(`http://unit/api/1/store/?sentry_key=${key}`, { method: "POST", body: "{}" }),
  );
  expect(noOrigin.headers.get("access-control-allow-origin")).toBeNull();
});

it("keeps the headers on routes that return a Response of their own", async () => {
  frontendApp([shop]);
  spyOn(featureFlagDAO, "servingConfig").mockResolvedValue({ flags: [], segments: [], etag: '"v1"' });
  const missing = await api.handle(
    new Request(`http://unit/ofrep/v1/evaluate/flags/missing?sentry_key=${key}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: shop },
      body: "{}",
    }),
  );
  expect(missing.status).toBe(404);
  expect(missing.headers.get("access-control-allow-origin")).toBe(shop);
  const unchanged = await api.handle(
    new Request(`http://unit/ofrep/v1/evaluate/flags?sentry_key=${key}`, {
      method: "POST",
      headers: { "content-type": "application/json", "if-none-match": '"v1"', origin: shop },
      body: "{}",
    }),
  );
  expect(unchanged.status).toBe(304);
  expect(unchanged.headers.get("access-control-allow-origin")).toBe(shop);
});

it("opens nothing else: the UI's API and the CLI upload carry no CORS headers", async () => {
  frontendApp([shop]);
  for (const path of ["/api/projects", "/api/settings/events-ttl", "/api/0/organizations/o/chunk-upload/"]) {
    const response = await preflight(path);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  }
});
