import * as Sentry from "@sentry/bun";
import { afterEach, expect, it, mock } from "bun:test";
import { join } from "node:path";
import { startCaptureListener, type CaptureListener } from "../../e2e/capture-listener";
import { createObservability } from "../observability";

const listeners: CaptureListener[] = [];
afterEach(() => listeners.splice(0).forEach((listener) => listener.stop()));

function enabled() {
  const listener = startCaptureListener();
  listeners.push(listener);
  return { listener, obs: createObservability(listener.dsn) };
}

const request = (path = "/api/apps/abc", headers: Record<string, string> = {}) =>
  new Request(`http://unit${path}`, { headers });

it("runs the callback and sends nothing when disabled, and creates no transaction for a span outside a request", async () => {
  {
    const obs = createObservability(undefined);
    expect(obs.enabled).toBe(false);
    expect(obs.span({ name: "q", op: "db" }, () => 7)).toBe(7);
    const response = new Response("ok");
    expect(await obs.traceRequest(request(), async () => response)).toBe(response);
    expect(() => obs.report(new Error("x"))).not.toThrow();
    expect(() => obs.nameRequest("GET /x")).not.toThrow();
    expect(() => obs.annotate({ a: 1 })).not.toThrow();
  }
  {
    mock.clearAllMocks();
    {
      const { listener, obs } = enabled();
      await obs.span({ name: "q", op: "db" }, async () => 1);
      await obs.flush();
      expect(listener.transactions()).toEqual([]);
    }
    {
      mock.clearAllMocks();
      const { listener, obs } = enabled();
      obs.annotate({ "cache.hit": true });
      createObservability(undefined).annotate({ "cache.hit": true });
      await obs.flush();
      expect(listener.transactions()).toEqual([]);
    }
  }
});

it("nests child spans under one transaction with their ops, annotates the innermost, renames the request transaction by pattern and continues an incoming sentry-trace header", async () => {
  {
    const { listener, obs } = enabled();
    await obs.traceRequest(request(), async () => {
      await obs.span({ name: "select 1", op: "db" }, () => Bun.sleep(2));
      await Bun.sleep(2);
      await obs.span({ name: "cached", op: "cache.get" }, () => Bun.sleep(2));
      return new Response("ok");
    });
    await obs.flush();
    const [transaction] = listener.transactions();
    expect(listener.transactions()).toHaveLength(1);
    expect(transaction?.spans.map((span) => span.op).sort()).toEqual(["cache.get", "db"]);
    expect(transaction?.spans.every((span) => span.traceId === transaction.traceId)).toBe(true);
  }
  {
    mock.clearAllMocks();
    const { listener, obs } = enabled();
    await obs.traceRequest(request(), async () => {
      await obs.span({ name: "cached", op: "cache.get" }, async () => {
        obs.annotate({ "cache.hit": true });
      });
      return new Response("ok");
    });
    await obs.flush();
    expect(listener.transactions()[0]?.spans[0]?.data["cache.hit"]).toBe(true);
  }
  {
    mock.clearAllMocks();
    const { listener, obs } = enabled();
    await obs.traceRequest(request("/api/apps/abc"), async () => {
      obs.nameRequest("GET /api/apps/:id");
      return new Response("ok");
    });
    await obs.flush();
    expect(listener.transactions()[0]?.name).toBe("GET /api/apps/:id");
  }
  {
    mock.clearAllMocks();
    const { listener, obs } = enabled();
    const traceId = "a".repeat(32);
    await obs.traceRequest(
      request("/api/apps/abc", { "sentry-trace": `${traceId}-${"b".repeat(16)}-1` }),
      async () => new Response("ok"),
    );
    await obs.flush();
    expect(listener.transactions()[0]?.traceId).toBe(traceId);
  }
});

it("links a reported error to the request trace, never throws when the endpoint is down, and marks the transaction failed on a 5xx response", async () => {
  {
    const { listener, obs } = enabled();
    await obs.traceRequest(request(), async () => {
      obs.report(new Error("linked"));
      return new Response("ok");
    });
    await obs.flush();
    expect(listener.errors()[0]?.message).toBe("linked");
    expect(listener.errors()[0]?.traceId).toBe(listener.transactions()[0]?.traceId);
  }
  {
    mock.clearAllMocks();
    const received = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<Response>();
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        received.resolve();
        return reply.promise;
      },
    });
    try {
      const obs = createObservability(`http://e2e@127.0.0.1:${server.port}/1`);
      const response = await obs.traceRequest(request(), async () => {
        obs.report(new Error("lost"));
        return obs.span({ name: "q", op: "db" }, () => new Response("ok"));
      });
      expect(response.status).toBe(200);
      await received.promise;
      const flushed = obs.flush(500);
      await Bun.sleep(20);
      void server.stop(true);
      expect(await flushed).toBe(false);
    } finally {
      reply.resolve(new Response());
      await server.stop(true);
    }
  }
  {
    mock.clearAllMocks();
    const { listener, obs } = enabled();
    await obs.traceRequest(request(), async () => new Response("no", { status: 500 }));
    await obs.flush();
    expect(listener.transactions()[0]?.status).not.toBe("ok");
  }
});

it("keeps reporting to its own DSN after a global Sentry.init elsewhere", async () => {
  const { listener, obs } = enabled();
  const other = startCaptureListener();
  listeners.push(other);
  Sentry.init({ dsn: other.dsn, defaultIntegrations: false, tracesSampleRate: 1 });
  await obs.traceRequest(request(), async () => new Response("ok"));
  await obs.flush();
  await Sentry.flush(1000);
  expect(listener.transactions()).toHaveLength(1);
  expect(other.transactions()).toEqual([]);
  await Sentry.close();
});

const root = join(import.meta.dir, "../..");

async function crash(body: string) {
  const listener = startCaptureListener();
  listeners.push(listener);
  const child = Bun.spawn(
    ["bun", "-e", `import "./backend/observability"; ${body}`],
    { cwd: root, env: { ...process.env, SENTRY_DSN: listener.dsn }, stdout: "ignore", stderr: "ignore" },
  );
  return { code: await child.exited, listener };
}

it("reports an uncaught exception and an unhandled rejection, and still exits non-zero", async () => {
  {
    const { code, listener } = await crash(`setTimeout(() => { throw new Error("uncaught-boom") }, 10);`);
    expect(code).not.toBe(0);
    expect(listener.errors().map((error) => error.message)).toContain("uncaught-boom");
  }
  {
    mock.clearAllMocks();
    const { code, listener } = await crash(`Promise.reject(new Error("rejected-boom")); await Bun.sleep(200);`);
    expect(code).not.toBe(0);
    expect(listener.errors().map((error) => error.message)).toContain("rejected-boom");
  }
});
