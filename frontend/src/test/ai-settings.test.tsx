import { afterEach, expect, it, spyOn } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
const {
  cleanup, fireEvent, render, screen,
  waitFor,
} = await import("@testing-library/react");
const source = { sendSource: true };
const { AppAiSettings } = await import("@/components/ai-settings");
const { AiConnection } = await import("@/components/ai-connection");

afterEach(cleanup);

const appId = "0190f5a0-0000-7000-8000-00000000000a";
const app = { id: appId, platform: "frontend" as const, aiConfig: null };
const mockFetch = (handler: (path: string, init?: RequestInit) => Response) =>
  spyOn(globalThis as { fetch: (url: RequestInfo | URL, init?: RequestInit) => Promise<Response> }, "fetch")
    .mockImplementation(async (url, init) => handler(String(url).split("?")[0]!, init));

it("loads the app's values, validates the rate, and saves both values together", async () => {
  const writes: unknown[] = [];
  const fetch = mockFetch((path, init) => {
    if (path === "/api/ai") return Response.json({ model: "model" });
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body));
      writes.push({ path, body });
      return Response.json(body);
    }
    return Response.json({ dailyLimit: 5, autoMinRate: 1.5, ...source });
  });
  render(<AppAiSettings app={app} canWrite onSaved={() => {}} />);
  const limit = await screen.findByLabelText<HTMLInputElement>("Suggestions per UTC day");
  const rate = screen.getByLabelText<HTMLInputElement>("Minimum events per minute");
  expect(limit.value).toBe("5");
  expect(rate.value).toBe("1.5");
  fireEvent.change(limit, { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(writes).toEqual([]);
  fireEvent.change(limit, { target: { value: "10" } });
  fireEvent.change(rate, { target: { value: "2" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(writes).toEqual([{
    path: `/api/apps/${appId}/ai-settings`, body: { dailyLimit: 10, autoMinRate: 2, ...source },
  }]));
  await screen.findByRole("button", { name: "Save" });
  fireEvent.change(limit, { target: { value: "" } });
  fireEvent.change(rate, { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(writes.at(-1)).toEqual({
    path: `/api/apps/${appId}/ai-settings`, body: { dailyLimit: null, autoMinRate: null, ...source },
  }));
  fetch.mockRestore();
});

it("the AI card has the send-source switch, checked by default, and saves it; the repository is not here", async () => {
  const writes: unknown[] = [];
  const fetch = mockFetch((path, init) => {
    if (path === "/api/ai") return Response.json({ model: "model" });
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body));
      writes.push(body);
      return Response.json(body);
    }
    return Response.json({ dailyLimit: 5, autoMinRate: null, ...source });
  });
  render(<AppAiSettings app={app} canWrite onSaved={() => {}} />);
  const send = await screen.findByLabelText<HTMLInputElement>("Send source code to the AI");
  expect(send.checked).toBe(true);
  expect(screen.queryByLabelText("Repository URL")).toBeNull();
  expect(screen.queryByLabelText("Branch")).toBeNull();
  fireEvent.click(send);
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(writes).toEqual([{ dailyLimit: 5, autoMinRate: null, sendSource: false }]));
  fetch.mockRestore();
});

it("says AI is off until a connection is saved, and disables the inputs for a reader", async () => {
  const fetch = mockFetch((path) =>
    Response.json(path === "/api/ai" ? { model: null } : { dailyLimit: null, autoMinRate: null, ...source }),
  );
  render(<AppAiSettings app={app} canWrite={false} onSaved={() => {}} />);
  expect(await screen.findByText(/AI is not configured/)).toBeTruthy();
  expect((await screen.findByLabelText("Suggestions per UTC day")).closest("fieldset")?.disabled).toBe(true);
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  fetch.mockRestore();
});

it("saves the suggestions and, for an ai app, the prompt content with one Save", async () => {
  const writes: { path: string; body: unknown }[] = [];
  const saved: unknown[] = [];
  const fetch = mockFetch((path, init) => {
    if (path === "/api/ai") return Response.json({ model: "model" });
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body));
      writes.push({ path, body });
      return Response.json(path.endsWith("/ai-config") ? { aiConfig: body } : body);
    }
    return Response.json({ dailyLimit: 5, autoMinRate: null, ...source });
  });
  render(
    <AppAiSettings
      app={{ ...app, platform: "ai" as const, aiConfig: { contentMode: "off", redactions: [] } }}
      canWrite
      onSaved={(patch) => saved.push(patch)}
    />,
  );
  fireEvent.click(await screen.findByLabelText(/Redacted/));
  fireEvent.change(screen.getByLabelText(/Patterns to redact/), { target: { value: "sk-.*\n\n" } });
  expect(screen.getAllByRole("button")).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Save LLM settings" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes).toContainEqual({ path: `/api/apps/${appId}/ai-settings`, body: { dailyLimit: 5, autoMinRate: null, ...source } });
  expect(writes).toContainEqual({ path: `/api/apps/${appId}/ai-config`, body: { contentMode: "redacted", redactions: ["sk-.*"] } });
  await waitFor(() => expect(saved).toEqual([{ aiConfig: { contentMode: "redacted", redactions: ["sk-.*"] } }]));
  fetch.mockRestore();
});

it("hands over the prompt content that was stored even when the suggestions could not be saved", async () => {
  const saved: unknown[] = [];
  const fetch = mockFetch((path, init) => {
    if (path === "/api/ai") return Response.json({ model: "model" });
    if (init?.method === "PUT")
      return path.endsWith("/ai-settings")
        ? Response.json({ error: "Down" }, { status: 500 })
        : Response.json({ aiConfig: JSON.parse(String(init.body)) });
    return Response.json({ dailyLimit: 5, autoMinRate: null, ...source });
  });
  render(
    <AppAiSettings
      app={{ ...app, platform: "ai" as const, aiConfig: { contentMode: "off", redactions: [] } }}
      canWrite
      onSaved={(patch) => saved.push(patch)}
    />,
  );
  fireEvent.click(await screen.findByLabelText(/Full/));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(saved).toEqual([{ aiConfig: { contentMode: "full", redactions: [] } }]));
  fetch.mockRestore();
});

it("does not save the prompt content of an invalid suggestions form", async () => {
  const writes: string[] = [];
  const fetch = mockFetch((path, init) => {
    if (path === "/api/ai") return Response.json({ model: "model" });
    if (init?.method === "PUT") writes.push(path);
    return Response.json({ dailyLimit: null, autoMinRate: 2, ...source });
  });
  render(<AppAiSettings app={{ ...app, platform: "ai" as const, aiConfig: null }} canWrite onSaved={() => {}} />);
  await screen.findByLabelText("Suggestions per UTC day");
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(writes).toEqual([]);
  fetch.mockRestore();
});

const catalog = [
  { id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1" },
  { id: "openrouter", name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1" },
  { id: "groq", name: "Groq", baseUrl: "https://api.groq.com/openai/v1" },
];
const mockConnection = (handler: (path: string, init?: RequestInit) => Response) =>
  mockFetch((path, init) =>
    path === "/api/settings/ai/providers"
      ? Response.json(catalog)
      : path === "/api/settings/ai/providers/groq/models"
        ? Response.json([{ id: "llama-3", inputPerMTok: 0.05, outputPerMTok: 0.08 }])
        : path === "/api/settings/ai/providers/openrouter/models"
        ? Response.json({ error: "No such provider" }, { status: 404 })
        : path === "/api/settings/ai/providers/openai/models"
        ? Response.json([
            { id: "gpt-4o", inputPerMTok: 2.5, outputPerMTok: 10 },
            { id: "gpt-free", inputPerMTok: null, outputPerMTok: null },
          ])
        : handler(path, init),
  );

it("shows the saved connection without its key, saves a changed model, and keeps the key unless one is typed", async () => {
  const writes: unknown[] = [];
  const fetch = mockConnection((_, init) => {
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body));
      writes.push(body);
      return Response.json({ baseUrl: body.baseUrl, model: body.model, keyConfigured: true });
    }
    return Response.json({ baseUrl: "https://ai.test/v1", model: "m", keyConfigured: true });
  });
  render(<AiConnection />);
  const url = await screen.findByLabelText<HTMLInputElement>("AI base URL");
  expect(url.value).toBe("https://ai.test/v1");
  expect(screen.getByLabelText<HTMLInputElement>("AI model").value).toBe("m");
  const key = screen.getByLabelText<HTMLInputElement>("AI API key");
  expect(key.value).toBe("");
  expect(key.placeholder).toBe("Saved. Leave blank to keep it");
  fireEvent.change(screen.getByLabelText("AI model"), { target: { value: "n" } });
  fireEvent.click(screen.getByRole("button", { name: "Save AI connection" }));
  await waitFor(() => expect(writes).toEqual([{ baseUrl: "https://ai.test/v1", model: "n" }]));
  fireEvent.change(key, { target: { value: "sk-new" } });
  fireEvent.click(screen.getByRole("button", { name: "Save AI connection" }));
  await waitFor(() => expect(writes.at(-1)).toEqual({ baseUrl: "https://ai.test/v1", model: "n", apiKey: "sk-new" }));
  await waitFor(() => expect(key.value).toBe(""));
  fireEvent.click(screen.getByRole("button", { name: "Clear saved key" }));
  await waitFor(() => expect(writes.at(-1)).toEqual({ baseUrl: "https://ai.test/v1", model: "n", apiKey: "" }));
  fetch.mockRestore();
});

it("warns that a changed base URL drops the saved key, and only then", async () => {
  const fetch = mockConnection(() => Response.json({ baseUrl: "https://ai.test/v1", model: "m", keyConfigured: true }));
  render(<AiConnection />);
  const url = await screen.findByLabelText("AI base URL");
  const warning = /Changing the base URL removes the saved key/;
  expect(screen.queryByText(warning)).toBeNull();
  fireEvent.change(screen.getByLabelText("AI model"), { target: { value: "n" } });
  expect(screen.queryByText(warning)).toBeNull();
  fireEvent.change(url, { target: { value: "https://other.test/v1" } });
  expect(screen.getByText(warning)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("AI API key"), { target: { value: "sk-new" } });
  expect(screen.queryByText(warning)).toBeNull();
  fetch.mockRestore();
});

it("starts empty, needs a URL and a model, and removes a saved connection", async () => {
  let saved = false;
  const calls: string[] = [];
  const fetch = mockConnection((_, init) => {
    calls.push(init?.method ?? "GET");
    if (init?.method === "DELETE") {
      saved = false;
      return new Response(null, { status: 200 });
    }
    return Response.json(saved
      ? { baseUrl: "https://ai.test/v1", model: "m", keyConfigured: false }
      : { baseUrl: "", model: "", keyConfigured: false });
  });
  render(<AiConnection />);
  await screen.findByLabelText("AI base URL");
  expect(screen.queryByRole("button", { name: "Remove AI connection" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Save AI connection" }));
  expect(calls).not.toContain("PUT");
  fetch.mockRestore();
  saved = true;
  const again = mockConnection((_, init) => {
    calls.push(init?.method ?? "GET");
    return init?.method === "DELETE"
      ? new Response(null, { status: 200 })
      : Response.json({ baseUrl: "https://ai.test/v1", model: "m", keyConfigured: false });
  });
  cleanup();
  render(<AiConnection />);
  fireEvent.click(await screen.findByRole("button", { name: "Remove AI connection" }));
  await waitFor(() => expect(calls).toContain("DELETE"));
  again.mockRestore();
});

it("hides the endpoint of a listed provider and picks its model from a priced list, Other and Custom aside", async () => {
  const writes: unknown[] = [];
  const fetch = mockConnection((_, init) => {
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body));
      writes.push(body);
      return Response.json({ ...body, keyConfigured: false });
    }
    return Response.json({ baseUrl: "", model: "", keyConfigured: false });
  });
  render(<AiConnection />);
  const provider = await screen.findByLabelText<HTMLSelectElement>("AI provider");
  await waitFor(() => expect(provider.options).toHaveLength(4));
  expect([...provider.options].map((option) => option.textContent)).toEqual(["Custom", "OpenAI", "OpenRouter", "Groq"]);
  expect(screen.getByLabelText("AI base URL")).toBeTruthy();

  fireEvent.change(provider, { target: { value: "https://api.openai.com/v1" } });
  expect(screen.queryByLabelText("AI base URL")).toBeNull();
  await waitFor(() => expect(screen.getByLabelText<HTMLSelectElement>("AI model").options?.length).toBeGreaterThan(2));
  const model = screen.getByLabelText<HTMLSelectElement>("AI model");
  expect([...model.options].map((option) => option.textContent)).toEqual([
    "Choose a model",
    "gpt-4o",
    "gpt-free",
    "Other…",
  ]);
  expect(screen.queryByText(/per M tokens/)).toBeNull();
  fireEvent.change(model, { target: { value: "gpt-4o" } });
  expect(screen.getByText("$2.5 in · $10 out per M tokens")).toBeTruthy();
  fireEvent.change(model, { target: { value: "gpt-free" } });
  expect(screen.queryByText(/per M tokens/)).toBeNull();
  fireEvent.change(model, { target: { value: "gpt-4o" } });

  fireEvent.change(provider, { target: { value: "https://api.groq.com/openai/v1" } });
  await waitFor(() => expect(screen.getByLabelText<HTMLSelectElement>("AI model").options).toHaveLength(3));
  expect(screen.getByLabelText<HTMLSelectElement>("AI model").value).toBe("");
  expect(screen.queryByText(/per M tokens/)).toBeNull();
  fireEvent.change(provider, { target: { value: "https://openrouter.ai/api/v1" } });
  await waitFor(() => expect(screen.getByLabelText("AI model").tagName).toBe("INPUT"));
  fireEvent.change(provider, { target: { value: "https://api.openai.com/v1" } });
  await waitFor(() => expect(screen.getByLabelText<HTMLSelectElement>("AI model").options).toHaveLength(4));
  fireEvent.change(screen.getByLabelText("AI model"), { target: { value: "gpt-4o" } });
  fireEvent.click(screen.getByRole("button", { name: "Save AI connection" }));
  await waitFor(() => expect(writes).toEqual([{ baseUrl: "https://api.openai.com/v1", model: "gpt-4o" }]));

  fireEvent.change(screen.getByLabelText("AI model"), { target: { value: "__other" } });
  const typed = screen.getByLabelText<HTMLInputElement>("AI model");
  expect(typed.tagName).toBe("INPUT");
  expect(typed.value).toBe("");

  fireEvent.change(provider, { target: { value: "" } });
  expect((screen.getByLabelText<HTMLInputElement>("AI base URL")).value).toBe("");
  expect(screen.getByLabelText("AI model").tagName).toBe("INPUT");
  fetch.mockRestore();
});

it("keeps a saved model the catalog no longer lists, as text", async () => {
  const fetch = mockConnection(() =>
    Response.json({ baseUrl: "https://api.openai.com/v1", model: "gpt-3.5-retired", keyConfigured: false }),
  );
  render(<AiConnection />);
  await waitFor(() => expect(screen.queryByLabelText("AI base URL")).toBeNull());
  await waitFor(() => expect((screen.getByLabelText("AI provider") as HTMLSelectElement).value).toBe("https://api.openai.com/v1"));
  const model = await screen.findByLabelText<HTMLInputElement>("AI model");
  expect(model.value).toBe("gpt-3.5-retired");
  await waitFor(() => expect(screen.getByLabelText("AI model").tagName).toBe("INPUT"));
  fetch.mockRestore();
});

it("leaves the URL and the model free text when the catalog cannot be loaded", async () => {
  const fetch = mockFetch((path) =>
    path === "/api/settings/ai/providers"
      ? Response.json({ error: "The model catalog is unavailable" }, { status: 503 })
      : Response.json({ baseUrl: "", model: "", keyConfigured: false }),
  );
  render(<AiConnection />);
  await screen.findByLabelText("AI base URL");
  expect(screen.queryByLabelText("AI provider")).toBeNull();
  fetch.mockRestore();
});
