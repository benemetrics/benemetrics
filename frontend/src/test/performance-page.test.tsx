import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const { act, cleanup, render, screen, waitFor } = await import("@testing-library/react");
const { createMemoryRouter, Outlet, RouterProvider } = await import("react-router-dom");
const { default: PerformancePage } = await import(
  "@/routes/projects.$projectId.apps.$appId.performance"
);
const { setSessionTokens } = await import("@/lib/api");

const stat = { count: 1440, p50: 40, p75: 60, p95: 120, p99: 200, mean: 0.01 };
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
  if (metric === "cls") return Response.json({ error: "boom" }, { status: 500 });
  return Response.json({ data: [{ dimension: "", ...stat, p75: metric === "lcp" ? 2100 : 80 }] });
}) as unknown as typeof fetch;

afterEach(cleanup);

function show() {
  setSessionTokens({ idToken: `h.${btoa(JSON.stringify({ groups: [] }))}.s` });
  const router = createMemoryRouter(
    [
      {
        path: "/projects/:projectId/apps/:appId",
        element: <Outlet context={{ app: { id: "a1", name: "Checkout" } }} />,
        children: [{ path: "performance", element: <PerformancePage /> }],
      },
    ],
    { initialEntries: ["/projects/p/apps/a1/performance"] },
  );
  render(<RouterProvider router={router} />);
}

it("shows each vital as it arrives, while the transactions still load", async () => {
  show();
  expect(await screen.findByText("2.1s")).toBeTruthy();
  expect(screen.queryByText("Loading performance metrics…")).toBeNull();
  expect(screen.getByRole("status", { name: "Loading transactions" })).toBeTruthy();
});

it("fills the table when its request answers, and the chart when the series does", async () => {
  show();
  await screen.findByText("2.1s");
  await act(async () => finishDuration());
  expect(await screen.findByRole("cell", { name: "GET /cart" })).toBeTruthy();
  expect(screen.queryByRole("status", { name: "Loading transactions" })).toBeNull();
  expect(screen.getByRole("status", { name: "Loading chart" })).toBeTruthy();
  await act(async () => finishSeries());
  await waitFor(() => expect(screen.queryByRole("status", { name: "Loading chart" })).toBeNull());
});

it("tells a failed vital from one without samples, and offers a retry", async () => {
  show();
  await screen.findByText("2.1s");
  expect(await screen.findByRole("button", { name: "Retry CLS" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Retry LCP" })).toBeNull();
});

it("does not mark the page as live", async () => {
  show();
  await screen.findByText("2.1s");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(screen.queryByText("live")).toBeNull();
});
