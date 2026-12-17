import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, render, screen, waitFor } = await import("@testing-library/react");
const { createMemoryRouter, Outlet, RouterProvider } = await import("react-router-dom");
const { default: IssuePage } = await import("@/routes/projects.$projectId.apps.$appId.issues.$issueId");
const { setSessionTokens } = await import("@/lib/api");

const issue = {
  id: "i1",
  appId: "a1",
  fingerprint: "TypeError@src/cart.ts:add",
  title: "TypeError: boom",
  culprit: "src/cart.ts:12",
  level: "error",
  type: "error",
  firstRelease: "2.4.0",
  lastRelease: "2.4.1",
  tags: "{}",
  status: "unresolved",
  resolvedAt: null,
  eventCount: 4,
  userCount: 2,
  firstSeen: new Date().toISOString(),
  lastSeen: new Date().toISOString(),
  latestEventId: null,
};
const occurrence = (eventId: string, user: string) => ({
  eventId,
  messageId: `m-${eventId}`,
  receivedAt: new Date().toISOString(),
  title: "TypeError: boom",
  level: "error",
  release: "2.4.1",
  environment: "production",
  user,
  replayId: "",
});
const older = {
  id: "e9",
  receivedAt: new Date().toISOString(),
  envelopeItems: JSON.stringify([
    {
      header: { type: "event" },
      payload: {
        level: "error",
        release: "2.4.0",
        environment: "staging",
        user: { email: "grace@example.com" },
        exception: {
          values: [
            {
              type: "TypeError",
              value: "boom",
              stacktrace: {
                frames: [{ filename: "src/older.ts", function: "olderCall", lineno: 3, colno: 1, in_app: true }],
              },
            },
          ],
        },
      },
    },
  ]),
};
let ticketAnswer: (() => Response) | undefined;
let ticketAsks = 0;
let tagAnswer: ((key: string) => Response) | undefined;
const tagAsks: string[] = [];
globalThis.fetch = (async (path: string) => {
  const tagKey = /\/issues\/i1\/tags\/([^/?]+)/.exec(path)?.[1];
  if (tagKey) {
    tagAsks.push(tagKey);
    return tagAnswer?.(tagKey) ?? Response.json({ data: [] });
  }
  if (/\/issues\/i1\/ticket$/.test(path)) {
    ticketAsks++;
    return ticketAnswer?.() ?? new Response("", { status: 404 });
  }
  if (/\/events\/e9$/.test(path)) return Response.json(older);
  if (/\/issues\/i1\/histogram/.test(path))
    return Response.json({ data: Array.from({ length: 24 }, () => ({ bucket: "", count: 1 })) });
  if (/\/issues\/i1\/events/.test(path)) return Response.json({ data: [occurrence("e1", "ada")] });
  return Response.json(issue);
}) as unknown as typeof fetch;

afterEach(() => {
  cleanup();
  ticketAnswer = undefined;
  ticketAsks = 0;
  tagAnswer = undefined;
  tagAsks.length = 0;
});

function show(search: string, canWrite = true, platform = "frontend") {
  setSessionTokens({ idToken: `h.${btoa(JSON.stringify({ groups: [] }))}.s` });
  const router = createMemoryRouter(
    [
      {
        path: "/projects/:projectId/apps/:appId",
        element: <Outlet context={{ app: { name: "Checkout", platform }, canWrite }} />,
        children: [{ path: "issues/:issueId", element: <IssuePage /> }],
      },
    ],
    { initialEntries: [`/projects/p/apps/a1/issues/i1${search}`] },
  );
  render(<RouterProvider router={router} />);
}

it("selects the latest event when no event is asked for", async () => {
  show("");
  expect((await screen.findByText(/^user:/)).textContent).toContain("ada");
});

it("selects the event it is opened from, even when it is not among the recent ones", async () => {
  show("?event=e9");
  expect((await screen.findByText(/^user:/)).textContent).toContain("grace@example.com");
  expect(screen.getByText("olderCall")).toBeTruthy();
  expect(screen.getByText("event e9")).toBeTruthy();
});

it("links to a prefilled Linear form", async () => {
  show("");
  const link = await screen.findByRole("link", { name: "Create in Linear" });
  const href = link.getAttribute("href") ?? "";
  expect(href.startsWith("https://linear.new?")).toBe(true);
  expect(new URL(href).searchParams.get("description")).toContain(
    "http://localhost/projects/p/apps/a1/issues/i1",
  );
  expect(link.getAttribute("target")).toBe("_blank");
});

it("does not give the Linear page access to the opener", async () => {
  show("");
  const link = await screen.findByRole("link", { name: "Create in Linear" });
  expect(link.getAttribute("rel")).toContain("noopener");
});

it("shows the Linear link to people who cannot write", async () => {
  show("", false);
  expect(await screen.findByRole("link", { name: "Create in Linear" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /resolve/i })).toBeNull();
});

const linearTicket = { identifier: "ENG-7", url: "https://linear.app/x/issue/ENG-7" };

it("shows the ticket instead of the create button when Linear has one", async () => {
  ticketAnswer = () => Response.json(linearTicket);
  show("");
  const link = await screen.findByRole("link", { name: "ENG-7" });
  expect(link.getAttribute("href")).toBe(linearTicket.url);
  expect(link.getAttribute("target")).toBe("_blank");
  expect(link.getAttribute("rel")).toContain("noopener");
  expect(screen.queryByRole("link", { name: "Create in Linear" })).toBeNull();
});

it("keeps the create button when there is no ticket", async () => {
  show("");
  expect(await screen.findByRole("link", { name: "Create in Linear" })).toBeTruthy();
  expect(screen.queryByRole("link", { name: /^ENG-/ })).toBeNull();
});

it("keeps the create button when Linear fails", async () => {
  ticketAnswer = () => new Response("", { status: 502 });
  show("");
  expect(await screen.findByRole("link", { name: "Create in Linear" })).toBeTruthy();
});

it("looks again when the window regains focus", async () => {
  show("");
  await screen.findByRole("link", { name: "Create in Linear" });
  ticketAnswer = () => Response.json(linearTicket);
  window.dispatchEvent(new Event("focus"));
  expect(await screen.findByRole("link", { name: "ENG-7" })).toBeTruthy();
});

it("does not ask Linear again on focus once it has the ticket", async () => {
  ticketAnswer = () => Response.json(linearTicket);
  show("");
  await screen.findByRole("link", { name: "ENG-7" });
  const asked = ticketAsks;
  window.dispatchEvent(new Event("focus"));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(ticketAsks).toBe(asked);
});

it("says so when it could not check Linear, and not when there is simply no ticket", async () => {
  ticketAnswer = () => new Response("", { status: 502 });
  show("");
  expect(await screen.findByText("Couldn't check Linear for an existing ticket")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Create in Linear" })).toBeTruthy();
  cleanup();
  ticketAnswer = undefined;
  show("");
  await screen.findByRole("link", { name: "Create in Linear" });
  expect(screen.queryByText("Couldn't check Linear for an existing ticket")).toBeNull();
});

const createDescription = async () =>
  new URL((await screen.findByRole("link", { name: "Create in Linear" })).getAttribute("href") ?? "").searchParams.get(
    "description",
  ) ?? "";

it("puts the top browsers and operating systems in the Linear description", async () => {
  tagAnswer = (key) =>
    Response.json({
      data: [{ value: key === "browser" ? "Chrome 131" : "macOS 14", events: 3, users: 2 }],
    });
  show("");
  await waitFor(async () => {
    const description = await createDescription();
    expect(description).toContain("**Top browsers**");
    expect(description).toContain("| Chrome 131 | 3 | 2 |");
    expect(description).toContain("| macOS 14 | 3 | 2 |");
  });
});

it("asks for the tags of the app's platform", async () => {
  show("", true, "mobile");
  await waitFor(() => expect([...tagAsks].sort()).toEqual(["device", "os"]));
  cleanup();
  tagAsks.length = 0;
  show("", true, "backend");
  await waitFor(() => expect([...tagAsks].sort()).toEqual(["runtime", "server_name"]));
});

it("still links to Linear, with the facts, when a breakdown fails", async () => {
  tagAnswer = () => new Response("", { status: 502 });
  show("");
  const description = await createDescription();
  expect(description).toContain("| Events | 4 |");
  expect(description).not.toContain("Top browsers");
});
