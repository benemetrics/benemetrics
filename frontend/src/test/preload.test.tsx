import { afterEach, beforeEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, fireEvent, render, screen } = await import("@testing-library/react");
const { MemoryRouter } = await import("react-router-dom");
const { Link } = await import("../components/app-link");
const { preload, preloadAll, setRoutes } = await import("../lib/preload");

const loaded: string[] = [];
const page = (name: string) => ({
  handle: { preload: () => void loaded.push(name) },
});

beforeEach(() => {
  loaded.length = 0;
  setRoutes([
    {
      path: "/projects/:projectId",
      ...page("project"),
      children: [
        { index: true, ...page("overview") },
        { path: "flags", ...page("flags") },
      ],
    },
    { path: "/settings", ...page("settings") },
    { path: "*" },
  ]);
});
afterEach(cleanup);

it("loads the code of the route a path leads to, with its layout, and nothing else", () => {
  preload("/projects/p1/flags?status=live");
  expect(loaded).toEqual(["project", "flags"]);
});

it("ignores a path no route has code for", () => {
  preload("/nowhere");
  expect(loaded).toEqual([]);
});

it("loads the code of every route", () => {
  preloadAll();
  expect(loaded.sort()).toEqual(["flags", "overview", "project", "settings"]);
});

it("starts loading a link's route as the pointer reaches it, or it gets focus", () => {
  render(
    <MemoryRouter>
      <Link to="/projects/$projectId/flags" params={{ projectId: "p1" }}>Flags</Link>
      <Link to="/settings">Settings</Link>
    </MemoryRouter>,
  );
  fireEvent.mouseEnter(screen.getByText("Flags"));
  expect(loaded).toEqual(["project", "flags"]);
  fireEvent.focus(screen.getByText("Settings"));
  expect(loaded).toEqual(["project", "flags", "settings"]);
});
