import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const {
  act, cleanup, render, screen,
  waitFor,
} = await import("@testing-library/react");
const { createMemoryRouter, Outlet, RouterProvider } = await import("react-router-dom");
const { default: PerformancePage } = await import(
  "@/routes/projects.$projectId.apps.$appId.performance"
);
const { setSessionTokens } = await import("@/lib/api");

const stat = { count: 1440, p50: 40, p75: 60, p95: 120, p99: 200, mean: 0.01 };
const card = (id: string, label: string, metric: string, format: string, position: number) => ({
  id,
  label,
  metric,
  dimension: null,
  summary: "p75",
  format,
  suffix: "",
  position,
});
const cards = [
  card("c1", "LCP", "lcp", "duration", 1),
  card("c2", "INP", "inp", "duration", 2),
  card("c3", "CLS", "cls", "number", 3),
];
const failing = new Set<string>();
let lcpReads = 0;
let cardListReads = 0;
let finishDuration = () => {};
let finishSeries = () => {};
globalThis.fetch = (async (path: string) => {
  const url = new URL(path, "http://localhost");
  const metric = url.searchParams.get("metric");
  if (url.pathname.endsWith("/events/live"))
    return new Response(
      new ReadableStream({
        start: (controller) => controller.enqueue(new TextEncoder().encode("{}\n")),
      }),
    );
  if (url.pathname.endsWith("/series"))
    return new Promise<Response>((resolve) => {
      finishSeries = () =>
        resolve(
          Response.json({
            points: [{ dimension: "GET /cart", bucketStart: new Date().toISOString(), p50: 40, p95: 120 }],
          }),
        );
    });
  if (metric === "duration")
    return new Promise<Response>((resolve) => {
      finishDuration = () => resolve(Response.json({ data: [{ dimension: "GET /cart", ...stat }] }));
    });
  if (metric === "failure_rate") return Response.json({ data: [{ dimension: "GET /cart", ...stat }] });
  if (url.pathname.endsWith("/metric-cards/reset"))
    return Response.json([card("d1", "Defaults", "lcp", "duration", 1)]);
  if (url.pathname.endsWith("/metric-cards")) {
    cardListReads += 1;
    return Response.json(cards);
  }
  if (url.pathname.endsWith("/metrics/stats")) {
    if (metric === "lcp") lcpReads += 1;
    if (failing.has(metric!)) return Response.json({ error: "boom" }, { status: 500 });
    return Response.json({
      data:
        metric === "lcp"
          ? { latest: 0, increase: 0, ...stat, p75: 2100 }
          : metric === "inp"
            ? { latest: 0, increase: 0, ...stat, p75: 80 }
            : null,
    });
  }
  return Response.json({ error: "unexpected" }, { status: 500 });
}) as unknown as typeof fetch;

afterEach(() => {
  cleanup();
  failing.clear();
});

function show(canWrite = false) {
  setSessionTokens({ idToken: `h.${btoa(JSON.stringify({ groups: [] }))}.s` });
  const router = createMemoryRouter(
    [
      {
        path: "/projects/:projectId/apps/:appId",
        element: <Outlet context={{ app: { id: "a1", name: "Checkout" }, canWrite }} />,
        children: [{ path: "performance", element: <PerformancePage /> }],
      },
    ],
    { initialEntries: ["/projects/p/apps/a1/performance"] },
  );
  render(<RouterProvider router={router} />);
}

it("shows the cards as their values arrive, while the transactions still load", async () => {
  show();
  expect(await screen.findByText("2.10 s")).toBeTruthy();
  expect(screen.getByText("80 ms")).toBeTruthy();
  expect(screen.getByText("—")).toBeTruthy();
  expect(screen.getByRole("status", { name: "Loading transactions" })).toBeTruthy();
});

it("fills the table when its request answers, and the chart when the series does", async () => {
  show();
  await screen.findByText("2.10 s");
  await act(async () => finishDuration());
  expect(await screen.findByRole("cell", { name: "GET /cart" })).toBeTruthy();
  expect(screen.queryByRole("status", { name: "Loading transactions" })).toBeNull();
  expect(screen.getByRole("status", { name: "Loading chart" })).toBeTruthy();
  await act(async () => finishSeries());
  await waitFor(() => expect(screen.queryByRole("status", { name: "Loading chart" })).toBeNull());
});

it("fails one card on its own, and retries just that card", async () => {
  failing.add("cls");
  show();
  expect(await screen.findByText("2.10 s")).toBeTruthy();
  expect(screen.getByText("80 ms")).toBeTruthy();
  const retry = await screen.findByRole("button", { name: "Retry CLS" });
  expect(screen.queryByRole("button", { name: "Retry LCP" })).toBeNull();
  failing.clear();
  await act(async () => retry.click());
  await waitFor(() => expect(screen.queryByRole("button", { name: "Retry CLS" })).toBeNull());
  expect(screen.getAllByText("—")).toHaveLength(1);
});

it("refetches the cards every minute, for the metrics a push writes without an event", async () => {
  const everyMinute: (() => void)[] = [];
  const setIntervalOf = globalThis.setInterval;
  globalThis.setInterval = ((handler: () => void, delay?: number, ...args: unknown[]) =>
    delay === 60_000
      ? (everyMinute.push(handler), 0)
      : setIntervalOf(handler, delay, ...args)) as typeof setInterval;
  try {
    lcpReads = 0;
    show();
    await screen.findByText("2.10 s");
    expect(lcpReads).toBe(1);
    expect(everyMinute).toHaveLength(1);
    await act(async () => everyMinute[0]!());
    await waitFor(() => expect(lcpReads).toBe(2));
  } finally {
    globalThis.setInterval = setIntervalOf;
  }
});

it("shows the cards a reset returns, without reading the list again", async () => {
  cardListReads = 0;
  show(true);
  await screen.findByText("2.10 s");
  expect(cardListReads).toBe(1);
  await act(async () => screen.getByRole("button", { name: "Edit cards" }).click());
  await act(async () => screen.getByRole("button", { name: "Reset to defaults" }).click());
  await act(async () => (await screen.findByRole("button", { name: "Reset" })).click());
  expect(await screen.findByText("Defaults")).toBeTruthy();
  expect(screen.queryByText("INP")).toBeNull();
  expect(cardListReads).toBe(1);
});

it("hides the card editor from a reader", async () => {
  show();
  await screen.findByText("2.10 s");
  expect(screen.queryByRole("button", { name: "Edit cards" })).toBeNull();
});

it("does not mark the page as live", async () => {
  show();
  await screen.findByText("2.10 s");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.queryByText("live")).toBeNull();
});
