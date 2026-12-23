import { afterEach, expect, it, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register({ url: "http://localhost/" });
const {
  cleanup, fireEvent, render, screen,
  waitFor,
} = await import("@testing-library/react");
const { AppForm } = await import("../components/create-forms");

afterEach(cleanup);

const saved = { id: "a", name: "Shop", platform: "frontend" as const, allowedOrigins: [] };

const open = (app?: { name: string; platform: "frontend" | "backend"; allowedOrigins: string[] }) => {
  const submit = mock(async () => saved);
  render(<AppForm projectName="P" {...(app ? { app } : {})} onDone={() => {}} onCancel={() => {}} submit={submit} />);
  return submit;
};

const origins = () => screen.getByLabelText("Allowed origins") as HTMLTextAreaElement;

it("lists the allowed origins of a frontend app, one per line, and saves them as origins", async () => {
  const submit = open({ name: "Shop", platform: "frontend", allowedOrigins: ["https://shop.example"] });
  expect(origins().value).toBe("https://shop.example");

  fireEvent.change(origins(), {
    target: { value: "https://shop.example\n\n  HTTPS://Admin.Example/dashboard?x=1 \nhttp://localhost:3000/" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save app" }));

  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
  expect(submit).toHaveBeenCalledWith({
    name: "Shop",
    platform: "frontend",
    allowedOrigins: ["https://shop.example", "https://admin.example", "http://localhost:3000"],
  });
});

it("refuses a line that is not a web address, without saving", async () => {
  const submit = open({ name: "Shop", platform: "frontend", allowedOrigins: [] });
  fireEvent.change(origins(), { target: { value: "https://shop.example\nshop.example" } });
  fireEvent.click(screen.getByRole("button", { name: "Save app" }));

  expect((await screen.findByRole("alert")).textContent).toContain("shop.example");
  expect(submit).not.toHaveBeenCalled();
});

it("shows the field only when editing a frontend app", () => {
  open({ name: "Api", platform: "backend", allowedOrigins: [] });
  expect(screen.queryByLabelText("Allowed origins")).toBeNull();
  cleanup();
  open();
  expect(screen.queryByLabelText("Allowed origins")).toBeNull();
});
