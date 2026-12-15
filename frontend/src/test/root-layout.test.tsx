import { afterEach, expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const { cleanup, render, screen } = await import("@testing-library/react");
const { createMemoryRouter, RouterProvider } = await import("react-router-dom");
const { RootLayout } = await import("@/components/root-layout");
const { setSessionTokens } = await import("@/lib/api");

afterEach(cleanup);

it("shows the sign out icon in place of the avatar's initials on hover", () => {
  setSessionTokens({
    idToken: `h.${btoa(JSON.stringify({ name: "Ada Lovelace", groups: [] }))}.s`,
  });
  const router = createMemoryRouter([{ path: "/", element: <RootLayout /> }]);
  render(<RouterProvider router={router} />);

  const button = screen.getByRole("button", { name: "Sign out" });
  const initials = screen.getByText("AL");
  const icon = button.querySelector("svg");
  expect(button.className).toContain("group");
  expect(initials.className).toContain("group-hover:hidden");
  expect(icon?.getAttribute("class")).toContain("group-hover:block");
});
