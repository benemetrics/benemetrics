import {
  afterEach, expect, it, spyOn,
  mock,
} from "bun:test";
import { appDAO } from "db/dao/apps";
import { featureFlagDAO } from "db/dao/feature-flags";
import { events, metrics } from "../nats";
import { ingest } from "../ingest";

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
  ingest.handle(
    new Request(`http://unit${path}${query}`, {
      method: "OPTIONS",
      headers: {
        origin,
        "access-control-request-method": "POST",
        "access-control-request-headers": requestHeaders,
      },
    }),
  );

it("answers every preflight on a public route, whatever the origin or key, echoing the requested headers", async () => {
  const lookup = frontendApp([shop]);
  for (const path of publicPaths)
    for (const [origin, query] of [
      [shop, `?sentry_key=${key}`],
      ["https://evil.example", `?sentry_key=${key}`],
      [shop, ""],
      [shop, "?sentry_key=nope"],
    ] as const) {
      const response = await preflight(path, origin, query, "content-type, x-custom");
      expect(response.status).toBe(204);
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
      expect(response.headers.get("access-control-allow-methods")).toBe("GET, POST, OPTIONS");
      expect(response.headers.get("access-control-allow-headers")).toBe("content-type, x-custom");
      expect(response.headers.get("access-control-max-age")).toBe("86400");
      expect(response.headers.get("access-control-allow-credentials")).toBeNull();
    }
  expect(lookup).not.toHaveBeenCalled();
});

it("gives a browser the answer to a request only when the app lists its origin", async () => {
  spyOn(events, "push").mockReturnValue(undefined as never);
  spyOn(metrics, "push").mockReturnValue(undefined as never);
  const post = (origin: string, query = `?sentry_key=${key}`) =>
    ingest.handle(
      new Request(`http://unit/api/1/store/${query}`, {
        method: "POST",
        body: '{"message":"hi"}',
        headers: { origin },
      }),
    );

  frontendApp([shop]);
  for (const response of [
    await post("https://evil.example"),
    await post(shop, "?sentry_key=nope"),
  ])
    expect(response.headers.get("access-control-allow-origin")).toBeNull();

  frontendApp([]);
  expect((await post(shop)).headers.get("access-control-allow-origin")).toBeNull();
});

it("lets an allowed origin read the answer to a request, an error included, and keeps the headers on routes that return a Response of their own", async () => {
  {
    frontendApp([shop]);
    spyOn(events, "push").mockReturnValue(undefined as never);
    spyOn(metrics, "push").mockReturnValue(undefined as never);
    const post = (origin: string, query: string) =>
      ingest.handle(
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

    const failed = await ingest.handle(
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
    const noOrigin = await ingest.handle(
      new Request(`http://unit/api/1/store/?sentry_key=${key}`, { method: "POST", body: "{}" }),
    );
    expect(noOrigin.headers.get("access-control-allow-origin")).toBeNull();
  }
  {
    mock.clearAllMocks();
    frontendApp([shop]);
    spyOn(featureFlagDAO, "servingConfig").mockResolvedValue({ flags: [], segments: [], etag: '"v1"' });
    const missing = await ingest.handle(
      new Request(`http://unit/ofrep/v1/evaluate/flags/missing?sentry_key=${key}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: shop },
        body: "{}",
      }),
    );
    expect(missing.status).toBe(404);
    expect(missing.headers.get("access-control-allow-origin")).toBe(shop);
    const unchanged = await ingest.handle(
      new Request(`http://unit/ofrep/v1/evaluate/flags?sentry_key=${key}`, {
        method: "POST",
        headers: { "content-type": "application/json", "if-none-match": '"v1"', origin: shop },
        body: "{}",
      }),
    );
    expect(unchanged.status).toBe(304);
    expect(unchanged.headers.get("access-control-allow-origin")).toBe(shop);
  }
});

it("opens nothing else: the UI's API and the CLI upload carry no CORS headers", async () => {
  frontendApp([shop]);
  for (const path of ["/api/projects", "/api/settings/events-ttl", "/api/0/organizations/o/chunk-upload/"]) {
    const response = await preflight(path);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  }
});
