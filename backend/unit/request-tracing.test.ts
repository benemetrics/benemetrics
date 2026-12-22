import { afterEach, expect, it, spyOn } from "bun:test";
import { Elysia, status, t } from "elysia";
import { startCaptureListener, type CaptureListener } from "../../e2e/capture-listener";
import { api } from "../api";
import { createObservability, observability } from "../observability";
import { isTraced, requestTracing } from "../request-tracing";

const listeners: CaptureListener[] = [];
afterEach(() => listeners.splice(0).forEach((listener) => listener.stop()));

const get = (path: string, method = "GET") => new Request(`http://unit${path}`, { method });

it("decides which requests are traced: the API, not the public routes, the health check or the assets", () => {
  for (const [method, path, traced] of [
    ["GET", "/api/apps/abc", true],
    ["GET", "/api/projects", true],
    ["GET", "/api/events", true],
    ["POST", "/api/k/envelope/", false],
    ["POST", "/api/k/envelope", false],
    ["POST", "/api/k/store/", false],
    ["POST", "/api/k/otlp/v1/traces", false],
    ["POST", "/api/k/logs", false],
    ["POST", "/api/0/organizations/o/chunk-upload/", false],
    ["POST", "/api/benemetrics/flags/track", false],
    ["GET", "/livez", false],
    ["GET", "/assets/main.js", false],
    ["POST", "/ofrep/v1/evaluate/flags/x", false],
  ] as const) {
    expect(isTraced(get(path, method))).toBe(traced);
  }
});

function traced() {
  const listener = startCaptureListener();
  listeners.push(listener);
  const obs = createObservability(listener.dsn);
  const app = new Elysia()
    .use(requestTracing(obs))
    .get("/api/apps/:id", ({ params }) => params.id)
    .get("/api/boom", () => {
      throw new Error("boom");
    })
    .post("/api/:id/envelope/", () => "ok");
  return { listener, obs, app };
}

it("names transactions by route pattern, not by URL", async () => {
  const { listener, obs, app } = traced();
  await app.handle(get("/api/apps/abc"));
  await app.handle(get("/api/apps/def"));
  await obs.flush();
  expect(listener.transactions().map((transaction) => transaction.name)).toEqual([
    "GET /api/apps/:id",
    "GET /api/apps/:id",
  ]);
});

it("groups every unknown path under one transaction name", async () => {
  const { listener, obs, app } = traced();
  await app.handle(get("/api/nope/123"));
  await app.handle(get("/api/nope/456"));
  await obs.flush();
  expect(new Set(listener.transactions().map((transaction) => transaction.name))).toEqual(new Set(["GET /api/*"]));
  expect(listener.transactions()).toHaveLength(2);
});

it("marks a throwing route's transaction failed", async () => {
  const { listener, obs, app } = traced();
  const response = await app.handle(get("/api/boom"));
  await obs.flush();
  expect(response.status).toBe(500);
  expect(listener.transactions()[0]?.status).not.toBe("ok");
});

it("creates no transaction for a public route, and serves requests untouched when disabled", async () => {
  const { listener, obs, app } = traced();
  await app.handle(get("/api/k/envelope/", "POST"));
  await obs.flush();
  expect(listener.transactions()).toEqual([]);
  const disabled = new Elysia().use(requestTracing(createObservability(undefined))).get("/api/apps/:id", ({ params }) => params.id);
  expect(await (await disabled.handle(get("/api/apps/abc"))).text()).toBe("abc");
});

const server = new Elysia()
  .use(api)
  .get("/boom", () => {
    throw new Error("x");
  })
  .get("/validated", () => "ok", { query: t.Object({ a: t.String() }) });

it("reports a 500 once, and neither a 400 nor a 404", async () => {
  const report = spyOn(observability, "report");
  expect((await server.handle(get("/boom"))).status).toBe(500);
  expect(report).toHaveBeenCalledTimes(1);
  expect((await server.handle(get("/validated"))).status).toBe(400);
  expect((await server.handle(get("/missing"))).status).toBe(404);
  expect(report).toHaveBeenCalledTimes(1);
});

it("keeps concurrent requests apart: each is named by its own route and holds its own spans", async () => {
  const listener = startCaptureListener();
  listeners.push(listener);
  const obs = createObservability(listener.dsn);
  const slow = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const app = new Elysia()
    .use(requestTracing(obs))
    .get("/api/slow/:id", async () => {
      await obs.span({ name: "slow work", op: "db" }, () => slow(60));
      return "slow";
    })
    .get("/api/fast/:id", async () => {
      await obs.span({ name: "fast work", op: "cache.get" }, () => slow(10));
      return "fast";
    });

  await Promise.all([app.handle(get("/api/slow/1")), app.handle(get("/api/fast/2")), app.handle(get("/api/fast/3"))]);
  await obs.flush();

  const byName = Object.fromEntries(listener.transactions().map((transaction) => [transaction.name, transaction]));
  expect(Object.keys(byName).sort()).toEqual(["GET /api/fast/:id", "GET /api/slow/:id"]);
  expect(byName["GET /api/slow/:id"]!.spans.map((span) => span.description)).toEqual(["slow work"]);
  expect(listener.transactions().filter((transaction) => transaction.name === "GET /api/fast/:id")).toHaveLength(2);
});

it("names a request a hook answered before its handler under the unmatched bucket, never by its URL", async () => {
  const listener = startCaptureListener();
  listeners.push(listener);
  const obs = createObservability(listener.dsn);
  const app = new Elysia()
    .use(requestTracing(obs))
    .guard({}, (scope) =>
      scope.resolve(({ request }) => (request.url.includes("denied") ? status(404, "") : {})).get("/api/things/:id", () => "ok"),
    );

  await app.handle(get("/api/things/denied-1"));
  await app.handle(get("/api/things/denied-2"));
  await obs.flush();

  expect(listener.transactions().map((transaction) => transaction.name)).toEqual(["GET /api/*", "GET /api/*"]);
});
