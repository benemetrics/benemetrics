import { describe, expect, it, spyOn } from "bun:test";
import { aiConnectionDAO } from "db/dao/ai/connection";
import { AiError, complete } from "../ai";
import { call, signIn } from "./helpers";

const connection = { baseUrl: "https://ai.test/v1", model: "m", apiKey: null };

const answer = (body: unknown, status = 200) =>
  spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify(body), { status }),
  );

describe("complete", () => {
  it("posts the two messages to the chat completions URL and answers the trimmed content", async () => {
    const fetched = answer({ choices: [{ message: { content: "  fix it\n" } }] });
    expect(await complete({ ...connection, baseUrl: "https://ai.test/v1/" }, "be brief", "boom")).toBe("fix it");
    const [url, init] = fetched.mock.calls[0]!;
    expect(url).toBe("https://ai.test/v1/chat/completions");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(init?.body as string)).toEqual({
      model: "m",
      max_tokens: 2000,
      messages: [
        { role: "system", content: "be brief" },
        { role: "user", content: "boom" },
      ],
    });
    expect(new Headers(init?.headers).has("authorization")).toBe(false);
  });

  it("sends the key as a bearer token when there is one", async () => {
    const fetched = answer({ choices: [{ message: { content: "ok" } }] });
    await complete({ ...connection, apiKey: "k" }, "s", "u");
    expect(new Headers(fetched.mock.calls[0]![1]?.headers).get("authorization")).toBe(
      "Bearer k",
    );
  });

  it("reports the provider's own error text with a failed status", async () => {
    answer({ error: { type: "invalid_request_error", message: "model: unknown model" } }, 400);
    await expect(complete(connection, "s", "u")).rejects.toThrow("The AI endpoint answered 400: model: unknown model");
    spyOn(globalThis, "fetch").mockResolvedValue(new Response("<html>bad gateway</html>", { status: 502 }));
    await expect(complete(connection, "s", "u")).rejects.toThrow("The AI endpoint answered 502: <html>bad gateway</html>");
    spyOn(globalThis, "fetch").mockResolvedValue(new Response("x".repeat(500), { status: 500 }));
    await expect(complete(connection, "s", "u")).rejects.toThrow(`The AI endpoint answered 500: ${"x".repeat(200)}`);
  });

  it("says when the model ran out of tokens before answering", async () => {
    answer({ choices: [{ finish_reason: "length", message: { content: null, reasoning: "thinking…" } }] });
    await expect(complete(connection, "s", "u")).rejects.toThrow(
      "The AI endpoint ran out of tokens before answering",
    );
  });

  it("throws an AiError for a failed status, no choices, empty content and a network failure", async () => {
    answer({ error: "no" }, 500);
    await expect(complete(connection, "s", "u")).rejects.toBeInstanceOf(AiError);
    answer({ choices: [] });
    await expect(complete(connection, "s", "u")).rejects.toBeInstanceOf(AiError);
    answer({ choices: [{ message: { content: "   " } }] });
    await expect(complete(connection, "s", "u")).rejects.toBeInstanceOf(AiError);
    spyOn(globalThis, "fetch").mockRejectedValue(new Error("down"));
    await expect(complete(connection, "s", "u")).rejects.toBeInstanceOf(AiError);
  });
});

describe("GET /api/ai", () => {
  it("answers the model, or null when AI is off", async () => {
    signIn();
    const find = spyOn(aiConnectionDAO, "find").mockResolvedValue(undefined);
    expect(await (await call("GET", "/api/ai")).json()).toEqual({ model: null });
    find.mockResolvedValue({ baseUrl: "https://ai.test/v1", model: "m", keyConfigured: true });
    const response = await call("GET", "/api/ai");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ model: "m" });
  });
});
