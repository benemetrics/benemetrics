import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register({ url: "http://localhost/" });
const {
  cleanup, fireEvent, render, screen,
  waitFor,
} = await import("@testing-library/react");
const { setSessionTokens } = await import("../lib/api");
const { ProjectTrackerLink } = await import("../components/project-tracker-link");

const link = "/api/projects/p/tracker-link";
const options = "/api/projects/p/tracker-options";
let tracker: Response = Response.json({ type: "jira", siteUrl: "https://acme.atlassian.net" });
let saved: { externalId: string; externalKey: string } | undefined;
let optionsAnswer: Response = Response.json([
  { id: "10000", key: "OPS", name: "Ops", issueTypeId: "10004" },
  { id: "20000", key: "DEV", name: "Dev", issueTypeId: "10004" },
]);
let refuse: Response | undefined;
const calls: { request: string; body: unknown }[] = [];
globalThis.fetch = (async (path: string, init?: RequestInit) => {
  const method = init?.method ?? "GET";
  calls.push({ request: `${method} ${path}`, body: init?.body ? JSON.parse(String(init.body)) : undefined });
  if (path === "/api/tracker") return tracker.clone();
  if (path === options) return optionsAnswer.clone();
  if (path === link && method === "GET")
    return saved ? Response.json(saved) : new Response("", { status: 404 });
  if (refuse) return refuse.clone();
  if (method === "PUT") {
    saved = JSON.parse(String(init?.body));
    return Response.json(saved);
  }
  saved = undefined;
  return new Response(null, { status: 200 });
}) as unknown as typeof fetch;

afterEach(() => {
  cleanup();
  calls.length = 0;
  saved = undefined;
  refuse = undefined;
  tracker = Response.json({ type: "jira", siteUrl: "https://acme.atlassian.net" });
  optionsAnswer = Response.json([
    { id: "10000", key: "OPS", name: "Ops", issueTypeId: "10004" },
    { id: "20000", key: "DEV", name: "Dev", issueTypeId: "10004" },
  ]);
});

const show = (canWrite = true) => {
  setSessionTokens({ idToken: `h.${btoa(JSON.stringify({ groups: [] }))}.s` });
  render(<ProjectTrackerLink projectId="p" canWrite={canWrite} />);
};

it("shows nothing when no tracker is connected, and asks for no options", async () => {
  tracker = new Response("", { status: 404 });
  show();
  await waitFor(() => expect(calls.some((call) => call.request === "GET /api/tracker")).toBe(true));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(calls.some((call) => call.request.endsWith("tracker-options"))).toBe(false);
});

it("shows nothing to someone who cannot write the project", async () => {
  show(false);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(calls.some((call) => call.request.endsWith("tracker-options"))).toBe(false);
});

it("offers the Jira projects, with the saved link selected", async () => {
  saved = { externalId: "20000", externalKey: "DEV" };
  show();
  const select = (await screen.findByLabelText("Jira project")) as HTMLSelectElement;
  await screen.findByRole("option", { name: "OPS — Ops" });
  await waitFor(() => expect(select.value).toBe("20000"));
  expect(screen.getByRole("option", { name: "Not linked" })).toBeTruthy();
});

it("offers the Linear teams under their own label", async () => {
  tracker = Response.json({ type: "linear" });
  show();
  expect(await screen.findByLabelText("Linear team")).toBeTruthy();
});

it("links the project to the chosen option", async () => {
  show();
  await screen.findByRole("option", { name: "OPS — Ops" });
  fireEvent.change(screen.getByLabelText("Jira project"), { target: { value: "10000" } });

  await waitFor(() =>
    expect((screen.getByLabelText("Jira project") as HTMLSelectElement).value).toBe("10000"),
  );
  expect(calls.find((call) => call.request === `PUT ${link}`)?.body).toEqual({
    externalId: "10000",
    externalKey: "OPS",
    issueTypeId: "10004",
  });
});

it("links a Linear team without an issue type", async () => {
  tracker = Response.json({ type: "linear" });
  optionsAnswer = Response.json([{ id: "t1", key: "ENG", name: "Engineering" }]);
  show();
  await screen.findByRole("option", { name: "ENG — Engineering" });
  fireEvent.change(screen.getByLabelText("Linear team"), { target: { value: "t1" } });

  await waitFor(() => expect(calls.some((call) => call.request === `PUT ${link}`)).toBe(true));
  expect(calls.find((call) => call.request === `PUT ${link}`)?.body).toEqual({
    externalId: "t1",
    externalKey: "ENG",
  });
});

it("unlinks when Not linked is chosen", async () => {
  saved = { externalId: "10000", externalKey: "OPS" };
  show();
  await screen.findByRole("option", { name: "OPS — Ops" });
  await waitFor(() => expect((screen.getByLabelText("Jira project") as HTMLSelectElement).value).toBe("10000"));
  fireEvent.change(screen.getByLabelText("Jira project"), { target: { value: "" } });

  await waitFor(() => expect(calls.some((call) => call.request === `DELETE ${link}`)).toBe(true));
  await waitFor(() => expect((screen.getByLabelText("Jira project") as HTMLSelectElement).value).toBe(""));
});

it("keeps the old link and shows the message when the save is refused", async () => {
  saved = { externalId: "10000", externalKey: "OPS" };
  show();
  await screen.findByRole("option", { name: "DEV — Dev" });
  await waitFor(() => expect((screen.getByLabelText("Jira project") as HTMLSelectElement).value).toBe("10000"));
  refuse = Response.json({ error: "Write access required" }, { status: 403 });
  fireEvent.change(screen.getByLabelText("Jira project"), { target: { value: "20000" } });

  expect((await screen.findByRole("alert")).textContent).toContain("Write access required");
  expect((screen.getByLabelText("Jira project") as HTMLSelectElement).value).toBe("10000");
});

it("says so when the tracker cannot list its options", async () => {
  optionsAnswer = Response.json({ error: "Jira could not be reached" }, { status: 502 });
  show();

  expect((await screen.findByRole("alert")).textContent).toContain("Jira could not be reached");
});
