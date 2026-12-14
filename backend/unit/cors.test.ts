import { afterEach, expect, it, spyOn } from "bun:test";
import { appDAO } from "db/dao/apps";
import { featureFlagDAO } from "db/dao/feature-flags";
import { events, metrics } from "../nats";
import { api } from "../api";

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

const preflight = (path: string, requestHeaders = "content-type, authorization") =>
  api.handle(
    new Request(`http://unit${path}`, {
      method: "OPTIONS",
      headers: {
        origin: "https://shop.example",
        "access-control-request-method": "POST",
        "access-control-request-headers": requestHeaders,
      },
    }),
  );

it("answers a preflight on every public route for any origin, echoing the requested headers", async () => {
  for (const path of publicPaths) {
    const response = await preflight(path, "content-type, authorization, x-sentry-auth");
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("access-control-allow-methods")).toBe("GET, POST, OPTIONS");
    expect(response.headers.get("access-control-allow-headers")).toBe(
      "content-type, authorization, x-sentry-auth",
    );
    expect(response.headers.get("access-control-max-age")).toBe("86400");
    expect(response.headers.get("access-control-allow-credentials")).toBeNull();
  }
});

it("lets a browser read the answer to a public request, an error included", async () => {
  const bad = await api.handle(
    new Request("http://unit/api/1/store/?sentry_key=nope", { method: "POST", body: "{}" }),
  );
  expect(bad.status).toBeGreaterThanOrEqual(400);
  expect(bad.headers.get("access-control-allow-origin")).toBe("*");

  spyOn(appDAO, "findByPublicKey").mockResolvedValue({
    id: "0190f5a0-0000-7000-8000-00000000000a",
    projectId: "0190f5a0-0000-7000-8000-000000000001",
    platform: "frontend",
    publicKey: "0".repeat(32),
    logConfig: null,
  });
  spyOn(events, "push").mockReturnValue(undefined as never);
  spyOn(metrics, "push").mockReturnValue(undefined as never);
  const ok = await api.handle(
    new Request(`http://unit/api/1/store/?sentry_key=${"0".repeat(32)}`, {
      method: "POST",
      body: '{"message":"hi"}',
      headers: { origin: "https://shop.example" },
    }),
  );
  expect(ok.status).toBe(200);
  expect(ok.headers.get("access-control-allow-origin")).toBe("*");
  expect(ok.headers.get("access-control-expose-headers")).toBe("*");
});

it("keeps the headers on routes that return a Response of their own", async () => {
  spyOn(appDAO, "findByPublicKey").mockResolvedValue({
    id: "0190f5a0-0000-7000-8000-00000000000a",
    projectId: "0190f5a0-0000-7000-8000-000000000001",
    publicKey: "0".repeat(32),
  } as never);
  spyOn(featureFlagDAO, "servingConfig").mockResolvedValue({ flags: [], segments: [], etag: '"v1"' });
  const missing = await api.handle(
    new Request(`http://unit/ofrep/v1/evaluate/flags/missing?sentry_key=${"0".repeat(32)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }),
  );
  expect(missing.status).toBe(404);
  expect(missing.headers.get("access-control-allow-origin")).toBe("*");
  const unchanged = await api.handle(
    new Request(`http://unit/ofrep/v1/evaluate/flags?sentry_key=${"0".repeat(32)}`, {
      method: "POST",
      headers: { "content-type": "application/json", "if-none-match": '"v1"' },
      body: "{}",
    }),
  );
  expect(unchanged.status).toBe(304);
  expect(unchanged.headers.get("access-control-allow-origin")).toBe("*");
});

it("opens nothing else: the UI's API and the CLI upload carry no CORS headers", async () => {
  for (const path of ["/api/projects", "/api/settings/events-ttl", "/api/0/organizations/o/chunk-upload/"]) {
    const response = await preflight(path);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  }
});
