import { arg, connect, ensureDemo, send, uploadSourceMaps, type DemoApp } from "./client";
import {
  errorEvent,
  feedback,
  hex,
  logLine,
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

const api = await connect(base, arg("user", "sso@example.com"), password);
const { projectId, apps } = await ensureDemo(api, arg("metrics-url", "http://localhost:9464/metrics"));
for (const app of apps)
  if (app.platform === "frontend" || app.platform === "backend")
    await uploadSourceMaps(base, api, { ...app, platform: app.platform });
const group = arg("group", "frontend-team");
const rules = await api<{ id: string; group: string }[]>("GET", "/api/permissions/rules?limit=100");
const rule = rules.find((rule) => rule.group === group);
if (rule) await api("PATCH", `/api/permissions/rules/${rule.id}`, { addProjectIds: [projectId], isEnabled: true });
else await api("POST", "/api/permissions/rules", { name: group, group, projectIds: [projectId], isEnabled: true, canWrite: false });
const sdkApps = apps.filter((app): app is DemoApp & { platform: "frontend" | "backend" | "mobile" } =>
  app.platform !== "service",
);

const moment = (): Ctx => ({
  now: Date.now(),
  release: pick(["2.3.9", "2.4.0", "2.4.1", "2.4.1"]),
  environment: Math.random() < 0.12 ? "staging" : "production",
});

const jobs: (() => Promise<void>)[] = [];
const counts = new Map<string, number>();
const queue = (what: string, job: () => Promise<void>) =>
  jobs.push(async () => {
    await job();
    counts.set(what, (counts.get(what) ?? 0) + 1);
  });

for (const app of sdkApps) {
  for (let count = 0; count < 260; count += 1)
    queue("errors", () => send(base, app, { items: [{ type: "event", payload: errorEvent(pickKind(app.platform), moment()) }] }));
  for (let count = 0; count < 200; count += 1)
    queue("transactions", () => send(base, app, { items: [{ type: "transaction", payload: randomTransaction(app.platform, moment()) }] }));
  for (let count = 0; count < 150; count += 1)
    queue("sessions", () => send(base, app, { items: [{ type: "session", payload: randomSession(moment()) }] }));
}

const web = apps.find(({ platform }) => platform === "frontend")!;
for (let count = 0; count < 8; count += 1) {
  const ctx = moment();
  const replayId = hex(16);
  queue("replays", async () => {
    const error = errorEvent(pickKind("frontend"), ctx, { replayId }) as { event_id: string };
    await send(base, web, { items: [{ type: "event", payload: error }] });
    for (const segment of [0, 1, 2]) await send(base, web, { items: replayItems(replayId, segment, ctx) });
    if (count % 2 === 0) await send(base, web, { items: [{ type: "feedback", payload: feedback(error.event_id, ctx) }] });
  });
}

const service = apps.find(({ platform }) => platform === "service")!;
for (let batch = 0; batch < 12; batch += 1)
  queue("log batches", () =>
    send(base, service, {
      lines: Array.from({ length: 40 }, () =>
        logLine(moment(), pick(["info", "info", "info", "info", "debug", "warning", "error"] as const)),
      ),
    }),
  );

await Promise.all(
  Array.from({ length: 8 }, async () => {
    while (jobs.length) await jobs.shift()!();
  }),
);
console.log([...counts].map(([what, count]) => `${count} ${what}`).join(", "));

for (const app of sdkApps.slice(0, 2)) {
  const listing = `/api/apps/${app.id}/issues?limit=50`;
  let issues = await api<{ data: { id: string }[] }>("GET", listing);
  for (let attempt = 0; attempt < 30 && issues.data.length < 3; attempt += 1) {
    await Bun.sleep(1000);
    issues = await api("GET", listing);
  }
  for (const [index, status] of (["resolved", "ignored"] as const).entries()) {
    const issue = issues.data[index + 1];
    if (issue) await api("PATCH", `/api/apps/${app.id}/issues/${issue.id}`, { status });
  }
  console.log(`${app.name}: ${issues.data.length} issues`);
}
