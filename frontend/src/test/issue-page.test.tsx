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
const failedSpan = {
  id: "e8",
  receivedAt: new Date().toISOString(),
  envelopeItems: JSON.stringify([
    {
      header: { type: "event" },
      payload: {
        level: "error",
        exception: { values: [{ type: "RateLimitError", value: "chat gpt-4o failed" }] },
        contexts: { trace: { trace_id: "t".repeat(32), span_id: "s".repeat(16) } },
      },
    },
  ]),
};
let ticketAnswer: (() => Response) | undefined;
let ticketAsks = 0;
let trackerAnswer: (() => Response) | undefined;
let linkAnswer: (() => Response) | undefined;
let tagAnswer: ((key: string) => Response) | undefined;
const tagAsks: string[] = [];
globalThis.fetch = (async (path: string) => {
  if (/\/api\/tracker$/.test(path)) return trackerAnswer?.() ?? Response.json({ type: "linear" });
  if (/\/projects\/p\/tracker-link$/.test(path)) return linkAnswer?.() ?? new Response("", { status: 404 });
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
  if (/\/events\/e8$/.test(path)) return Response.json(failedSpan);
  if (/\/issues\/i1\/histogram/.test(path))
    return Response.json({ data: Array.from({ length: 24 }, () => ({ bucket: "", count: 1 })) });
  if (/\/issues\/i1\/events/.test(path)) return Response.json({ data: [occurrence("e1", "ada")] });
  return Response.json(issue);
}) as unknown as typeof fetch;

afterEach(() => {
  cleanup();
  ticketAnswer = undefined;
  ticketAsks = 0;
  trackerAnswer = undefined;
  linkAnswer = undefined;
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

it("links an ai app's issue to the LLM trace of its event, and no other app's", async () => {
  show("?event=e8", true, "ai");
  const link = await screen.findByRole("link", { name: "View LLM trace" });
  expect(link.getAttribute("href")).toBe(`/projects/p/apps/a1/traces/${"t".repeat(32)}`);
  cleanup();

  show("?event=e8");
  await screen.findByText("event e8");
  expect(screen.queryByRole("link", { name: "View LLM trace" })).toBeNull();
  cleanup();

  show("?event=e9", true, "ai");
  await screen.findByText("event e9");
  expect(screen.queryByRole("link", { name: "View LLM trace" })).toBeNull();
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
  await new Promise((resolve) => setTimeout(resolve, 100));
  const asked = ticketAsks;
  window.dispatchEvent(new Event("focus"));
  await new Promise((resolve) => setTimeout(resolve, 100));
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

const jiraTracker = { type: "jira", siteUrl: "https://acme.atlassian.net" };

const jiraLink = () => Response.json({ externalId: "10000", externalKey: "OPS", issueTypeId: "10004" });

it("links to the prefilled Jira form of the project's Jira project", async () => {
  trackerAnswer = () => Response.json(jiraTracker);
  linkAnswer = jiraLink;
  show("");
  const link = await screen.findByRole("link", { name: "Create in Jira" });
  const href = new URL(link.getAttribute("href") ?? "");
  expect(href.origin + href.pathname).toBe("https://acme.atlassian.net/secure/CreateIssueDetails!init.jspa");
  expect(href.searchParams.get("pid")).toBe("10000");
  expect(href.searchParams.get("issuetype")).toBe("10004");
  expect(href.searchParams.get("description")).toContain("http://localhost/projects/p/apps/a1/issues/i1");
  expect(link.getAttribute("target")).toBe("_blank");
  expect(link.getAttribute("rel")).toContain("noopener");
  expect(screen.queryByRole("link", { name: "Create in Linear" })).toBeNull();
});

it("offers no Jira create link until the project is linked to a Jira project", async () => {
  trackerAnswer = () => Response.json(jiraTracker);
  show("");
  expect(await screen.findByText("Link a Jira project on the project page")).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Create in Jira" })).toBeNull();
});

it("tells someone who cannot write the project that none is linked, not to link one", async () => {
  trackerAnswer = () => Response.json(jiraTracker);
  show("", false);
  expect(await screen.findByText("No Jira project is linked to this project")).toBeTruthy();
  expect(screen.queryByText("Link a Jira project on the project page")).toBeNull();
});

it("opens the linked team's form in Linear", async () => {
  linkAnswer = () => Response.json({ externalId: "t1", externalKey: "ENG" });
  show("");
  const link = await screen.findByRole("link", { name: "Create in Linear" });
  const href = new URL(link.getAttribute("href") ?? "");
  expect(href.origin + href.pathname).toBe("https://linear.app/team/ENG/new");
  expect(screen.queryByText(/Link a .* project/)).toBeNull();
});

it("shows the Jira ticket key instead of the create button when Jira has one", async () => {
  trackerAnswer = () => Response.json(jiraTracker);
  ticketAnswer = () => Response.json({ identifier: "OPS-12", url: "https://acme.atlassian.net/browse/OPS-12" });
  show("");
  const link = await screen.findByRole("link", { name: "OPS-12" });
  expect(link.getAttribute("href")).toBe("https://acme.atlassian.net/browse/OPS-12");
  expect(screen.queryByRole("link", { name: "Create in Jira" })).toBeNull();
});

it("names Jira when it could not be checked", async () => {
  trackerAnswer = () => Response.json(jiraTracker);
  ticketAnswer = () => new Response("", { status: 502 });
  show("");
  expect(await screen.findByText("Couldn't check Jira for an existing ticket")).toBeTruthy();
});

it("puts the breakdowns in the Jira description in wiki markup", async () => {
  trackerAnswer = () => Response.json(jiraTracker);
  linkAnswer = jiraLink;
  tagAnswer = () => Response.json({ data: [{ value: "Chrome 131", events: 3, users: 2 }] });
  show("");
  await waitFor(() => {
    const link = screen.getByRole("link", { name: "Create in Jira" });
    const description = new URL(link.getAttribute("href") ?? "").searchParams.get("description") ?? "";
    expect(description).toContain("|Chrome 131|3|2|");
  });
});

it("shows no tracker button and asks nothing more when no tracker is connected", async () => {
  trackerAnswer = () => new Response("", { status: 404 });
  show("");
  await screen.findByText("TypeError: boom");
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(screen.queryByRole("link", { name: /^Create in/ })).toBeNull();
  expect(ticketAsks).toBe(0);
  expect(tagAsks).toEqual([]);
});
