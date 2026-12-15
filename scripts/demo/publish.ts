import { arg, connect, ensureDemo, send, type DemoApp } from "./client";
import {
  errorEvent,
  feedback,
  hex,
  logLine,
  metricsText,
  pick,
  pickKind,
  randomSession,
  randomTransaction,
  replayItems,
  type Ctx,
} from "./payloads";

const base = arg("url", "http://localhost:3000");
const password = arg("password", process.env["DEMO_PASSWORD"] ?? "");
if (!password) throw new Error("Pass the admin's password: --password, or DEMO_PASSWORD");
const rate = Number(arg("rate", "2"));
const port = Number(arg("metrics-port", "9464"));

const api = await connect(base, arg("user", "sso@example.com"), password);
const { apps } = await ensureDemo(api, `http://localhost:${port}/metrics`);
const sdk = (platform: string) => apps.find((app) => app.platform === platform) as DemoApp & { platform: "frontend" | "backend" | "mobile" };
const web = sdk("frontend");
const service = apps.find(({ platform }) => platform === "service")!;

const ctx = (): Ctx => ({
  now: Date.now(),
  release: Math.random() < 0.85 ? "2.4.1" : "2.4.0",
  environment: Math.random() < 0.1 ? "staging" : "production",
});

let tick = 0;
const server = Bun.serve({
  port,
  fetch: () =>
    new Response(metricsText({ ctx: ctx(), tick }), {
      headers: { "content-type": "text/plain; version=0.0.4" },
    }),
});
const metricsTimer = setInterval(() => (tick += 1), 1000);

const sent = new Map<string, number>();
const failed = { count: 0 };
const publish = (what: string, app: DemoApp, items: { type: string; payload: unknown }[]) =>
  send(base, app, { items }).then(() => void sent.set(what, (sent.get(what) ?? 0) + 1));

const actions: [weight: number, run: () => Promise<void>][] = [
  [30, () => {
    const app = sdk(pick(["frontend", "backend", "backend", "mobile"]));
    return publish("errors", app, [{ type: "event", payload: errorEvent(pickKind(app.platform), ctx()) }]);
  }],
  [35, () => {
    const app = sdk(pick(["frontend", "backend", "backend", "mobile"]));
    return publish("transactions", app, [{ type: "transaction", payload: randomTransaction(app.platform, ctx()) }]);
  }],
  [15, () => {
    const app = sdk(pick(["frontend", "backend", "mobile"]));
    return publish("sessions", app, [{ type: "session", payload: randomSession(ctx()) }]);
  }],
  [15, () =>
    send(base, service, {
      lines: Array.from({ length: 1 + Math.floor(Math.random() * 5) }, () =>
        logLine(ctx(), pick(["info", "info", "info", "info", "debug", "warning", "error"] as const)),
      ),
    }).then(() => void sent.set("log batches", (sent.get("log batches") ?? 0) + 1))],
  [3, async () => {
    const at = ctx();
    const replayId = hex(16);
    const error = errorEvent(pickKind("frontend"), at, { replayId }) as { event_id: string };
    await publish("replays", web, [{ type: "event", payload: error }]);
    for (const segment of [0, 1, 2]) await publish("replay segments", web, replayItems(replayId, segment, at));
  }],
  [2, () => {
    const at = ctx();
    const error = errorEvent(pickKind("frontend"), at) as { event_id: string };
    return publish("feedback", web, [
      { type: "event", payload: error },
      { type: "feedback", payload: feedback(error.event_id, at) },
    ]);
  }],
];
const total = actions.reduce((sum, [weight]) => sum + weight, 0);

console.log(`Publishing ${rate}/s to ${apps.length} apps; metrics at http://localhost:${port}/metrics. Ctrl-C stops.`);
let running = true;
process.on("SIGINT", () => (running = false));
process.on("SIGTERM", () => (running = false));
let lastReport = Date.now();
while (running) {
  let left = Math.random() * total;
  const [, run] = actions.find(([weight]) => (left -= weight) < 0) ?? actions[0]!;
  await run().catch((cause: unknown) => {
    failed.count += 1;
    console.error(cause instanceof Error ? cause.message : cause);
  });
  if (Date.now() - lastReport > 10_000) {
    lastReport = Date.now();
    console.log(
      [...sent].map(([what, count]) => `${count} ${what}`).join(", ") + (failed.count ? `, ${failed.count} failed` : ""),
    );
  }
  await Bun.sleep((1000 / rate) * (0.5 + Math.random()));
}
clearInterval(metricsTimer);
await server.stop();
console.log("Stopped.");
