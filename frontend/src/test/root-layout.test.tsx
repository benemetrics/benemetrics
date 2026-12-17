import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, fireEvent, render, screen } = await import("@testing-library/react");
const { createMemoryRouter, RouterProvider } = await import("react-router-dom");
const { RootLayout } = await import("@/components/root-layout");
const { setSessionTokens } = await import("@/lib/api");

globalThis.fetch = (async () => Response.json({})) as unknown as typeof fetch;

afterEach(cleanup);

const open = () => {
  setSessionTokens({
    idToken: `h.${btoa(JSON.stringify({ name: "Ada Lovelace", groups: [] }))}.s`,
  });
  const router = createMemoryRouter([{ path: "/", element: <RootLayout /> }]);
  render(<RouterProvider router={router} />);
  return screen.getByRole("button", { name: "Ada Lovelace" });
};

it("shows the sign out icon on hover, and a tap on the avatar toggles it", () => {
  const avatar = open();
  const signOut = screen.getByRole("button", { name: "Sign out" });
  expect(avatar.textContent).toBe("AL");
  expect(avatar.getAttribute("aria-expanded")).toBe("false");
  expect(signOut.className).toContain("group-hover:w-7");
  expect(signOut.className).not.toContain("destructive");
  expect(signOut.className).toContain("w-0");

  fireEvent.click(avatar);
  expect(avatar.getAttribute("aria-expanded")).toBe("true");
  expect(signOut.className).not.toContain("w-0");

  fireEvent.click(avatar);
  expect(avatar.getAttribute("aria-expanded")).toBe("false");
  expect(signOut.className).toContain("w-0");
});

it("closes the sign out icon on a tap elsewhere", () => {
  const avatar = open();
  fireEvent.click(avatar);
  expect(avatar.getAttribute("aria-expanded")).toBe("true");

  fireEvent.pointerDown(document.body);
  expect(avatar.getAttribute("aria-expanded")).toBe("false");
});

it("toggles the dark theme and remembers the choice", () => {
  open();
  const toggle = screen.getByRole("button", { name: "Toggle dark mode" });
  expect(document.documentElement.classList.contains("dark")).toBe(false);

  fireEvent.click(toggle);
  expect(document.documentElement.classList.contains("dark")).toBe(true);
  expect(localStorage.getItem("theme")).toBe("dark");

  fireEvent.click(toggle);
  expect(document.documentElement.classList.contains("dark")).toBe(false);
  expect(localStorage.getItem("theme")).toBe("light");
});
