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
  const signOutBox = screen.getByRole("button", { name: "Sign out" }).parentElement!;
  expect(avatar.textContent).toBe("AL");
  expect(avatar.getAttribute("aria-expanded")).toBe("false");
  expect(signOutBox.className).toContain("group-hover:block");
  expect(signOutBox.className).toContain("hidden");

  fireEvent.click(avatar);
  expect(avatar.getAttribute("aria-expanded")).toBe("true");
  expect(signOutBox.className).not.toContain("hidden");

  fireEvent.click(avatar);
  expect(avatar.getAttribute("aria-expanded")).toBe("false");
  expect(signOutBox.className).toContain("hidden");
});

it("closes the sign out icon on a tap elsewhere", () => {
  const avatar = open();
  fireEvent.click(avatar);
  expect(avatar.getAttribute("aria-expanded")).toBe("true");

  fireEvent.pointerDown(document.body);
  expect(avatar.getAttribute("aria-expanded")).toBe("false");
});
