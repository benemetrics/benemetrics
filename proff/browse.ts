import { BASE_URL, api, readState, stateFile } from "./lib";

interface Stacks {
  sut: Record<"web" | "api" | "ops", { id: string; projectId: string }>;
}

const seconds = Number(process.env.BROWSE ?? 360);
const { sut } = await readState<Stacks>("stacks");
const origin = BASE_URL;
const project = `/projects/${sut.web.projectId}`;
const app = (name: "web" | "api" | "ops") => `${project}/apps/${sut[name].id}`;

const view = new Bun.WebView({ backend: "chrome", width: 1440, height: 900 });
await view.navigate(origin);
for (let i = 0; i < 100 && !(await view.evaluate(`!!document.querySelector("#kc-login")`).catch(() => false)); i++) await Bun.sleep(300);
await view.evaluate(`(() => { document.querySelector("#username").value = "sso@example.com"; document.querySelector("#password").value = "sentry"; document.querySelector("#kc-login").click(); })()`);
for (let i = 0; i < 100 && !(await view.evaluate(`!!sessionStorage.getItem("benemetrics.credential")`).catch(() => false)); i++) await Bun.sleep(300);
console.log("logged in through Keycloak");

interface Visit {
  page: string;
  path: string;
  at: number;
  readyMs: number;
  fcpMs: number;
  requests: Array<{ url: string; ms: number }>;
}
const visits: Visit[] = [];

async function visit(page: string, path: string, click?: string) {
  const at = Date.now();
  await view.navigate(`${origin}${path}`);
  await Bun.sleep(3500);
  const timing = JSON.parse((await view.evaluate(`JSON.stringify({
    fcp: Math.round(performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? 0),
    calls: performance.getEntriesByType("resource").filter((e) => e.name.includes("/api/") && !/\\/(envelope|live)/.test(e.name)).map((e) => ({ url: e.name.replace(location.origin, "").replace(/[0-9a-f-]{32,36}/g, ":id").split("?")[0], ms: Math.round(e.duration), end: Math.round(e.responseEnd) })),
  })`)) as string) as { fcp: number; calls: Array<{ url: string; ms: number; end: number }> };
  const readyMs = Math.max(timing.fcp, ...timing.calls.map((c) => c.end));
  visits.push({ page, path, at, readyMs, fcpMs: timing.fcp, requests: timing.calls });
  console.log(`${String(readyMs).padStart(6)}ms  ${page}`);
  if (click) {
    const href = (await view.evaluate(`(document.querySelector('a[href*="${click}"]') || {}).getAttribute?.("href") ?? ""`)) as string;
    if (href) await visit(`${page} detail`, href);
  }
}

const issues = (await api<{ data: Array<{ id: string }> }>("GET", `/apps/${sut.web.id}/issues?sort=frequent&limit=20`)).data;
const journey = [
  () => visit("projects home", "/"),
  () => visit("project", project),
  () => visit("web issues", app("web"), "/issues/"),
  () => visit("web issue (top)", `${app("web")}/issues/${issues[Math.floor(Math.random() * Math.min(issues.length, 8))]?.id ?? ""}`),
  () => visit("web events", `${app("web")}/events`, "/events/"),
  () => visit("web performance", `${app("web")}/performance`),
  () => visit("web traces", `${app("web")}/traces`, "/traces/"),
  () => visit("web releases", `${app("web")}/releases`),
  () => visit("web alerts", `${app("web")}/alerts`),
  () => visit("web settings", `${app("web")}/settings`),
  () => visit("api issues", app("api"), "/issues/"),
  () => visit("api events", `${app("api")}/events`, "/events/"),
  () => visit("api performance", `${app("api")}/performance`),
  () => visit("api traces", `${app("api")}/traces`, "/traces/"),
  () => visit("ops events", `${app("ops")}/events`),
  () => visit("ops performance", `${app("ops")}/performance`),
  () => visit("flags", `${project}/flags`),
  () => visit("notifications", "/notifications"),
  () => visit("settings permissions", "/settings/permissions"),
  () => visit("settings jobs", "/settings/jobs"),
  () => visit("settings integrations", "/settings/integrations"),
];

const end = Date.now() + seconds * 1000;
let round = 0;
while (Date.now() < end) {
  console.log(`-- round ${++round}`);
  for (const step of journey) {
    if (Date.now() >= end) break;
    await step().catch((error) => console.log("step failed:", String(error).slice(0, 200)));
    await Bun.sleep(500 + Math.random() * 1000);
  }
}
await view.close();
await Bun.write(stateFile("browse"), JSON.stringify({ seconds, rounds: round, visits }, null, 1));
console.log(`done: ${visits.length} page loads`);
