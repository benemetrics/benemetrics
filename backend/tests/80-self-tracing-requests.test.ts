// Request tracing against the real OFREP routes and the real services.
import { afterAll, expect, it } from "bun:test";
import { Elysia, ElysiaCustomStatusResponse } from "elysia";
import { startCaptureListener } from "../../e2e/capture-listener";
import { createObservability } from "../observability";
import { requestTracing } from "../request-tracing";
import { openFeatureRoutes } from "../routes/public/ofrep";

const listener = startCaptureListener();
const obs = createObservability(listener.dsn);
afterAll(() => listener.stop());

const app = new Elysia()
  .use(requestTracing(obs))
  .onError(({ error, set }) => {
    if (error instanceof ElysiaCustomStatusResponse) {
      set.status = error.code;
      return error.response;
    }
    obs.report(error);
    return new Response("failed", { status: 500 });
  })
  .use(openFeatureRoutes)
  .use(
    new Elysia({ prefix: "/api" })
      .get("/apps/:id", ({ params }) => params.id)
      .get("/boom", () => {
        throw new Error("boom");
      }),
  );

const evaluate = () =>
  app.handle(
    new Request("http://localhost/ofrep/v1/evaluate/flags", {
      method: "POST",
      headers: { "X-Sentry-Auth": `Sentry sentry_key=${"a".repeat(32)}`, "content-type": "application/json" },
      body: "{}",
    }),
  );

it("traces only the UI-facing requests of a concurrent burst", async () => {
  const statuses = await Promise.all([
    ...Array.from({ length: 5 }, (_, i) => app.handle(new Request(`http://localhost/api/apps/${i}`)).then((r) => r.status)),
    ...Array.from({ length: 5 }, () => evaluate().then((r) => r.status)),
  ]);
  await obs.flush();
  expect(statuses.slice(0, 5)).toEqual([200, 200, 200, 200, 200]);
  expect(statuses.slice(5).every((status) => status === 401)).toBe(true);
  expect(listener.transactions()).toHaveLength(5);
  expect(listener.transactions().every((transaction) => transaction.name === "GET /api/apps/:id")).toBe(true);
});

it("links a 500's error event to the request's transaction", async () => {
  const before = listener.transactions().length;
  const response = await app.handle(new Request("http://localhost/api/boom"));
  await obs.flush();
  const transaction = listener.transactions()[before];
  expect(response.status).toBe(500);
  expect(transaction?.name).toBe("GET /api/boom");
  expect(listener.errors().at(-1)).toEqual({ message: "boom", traceId: transaction?.traceId });
});
