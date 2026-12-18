import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { AiError, aiModel, complete } from "../ai";
import { call, signIn } from "./helpers";

const configure = (env: Record<string, string | undefined>) => {
  for (const key of ["AI_BASE_URL", "AI_API_KEY", "AI_MODEL"])
    delete process.env[key];
  for (const [key, value] of Object.entries(env))
    if (value !== undefined) process.env[key] = value;
};

const answer = (body: unknown, status = 200) =>
  spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify(body), { status }),
  );

afterEach(() => configure({}));

describe("aiModel", () => {
  it("is null without a base URL or without a model, and the model with both", () => {
    configure({});
    expect(aiModel()).toBeNull();
    configure({ AI_BASE_URL: "https://ai.test/v1" });
    expect(aiModel()).toBeNull();
    configure({ AI_MODEL: "m" });
    expect(aiModel()).toBeNull();
    configure({ AI_BASE_URL: "https://ai.test/v1", AI_MODEL: "m" });
    expect(aiModel()).toBe("m");
  });
});

describe("complete", () => {
  it("posts the two messages to the chat completions URL and answers the trimmed content", async () => {
    configure({ AI_BASE_URL: "https://ai.test/v1/", AI_MODEL: "m" });
    const fetched = answer({ choices: [{ message: { content: "  fix it\n" } }] });
    expect(await complete("be brief", "boom")).toBe("fix it");
    const [url, init] = fetched.mock.calls[0]!;
    expect(url).toBe("https://ai.test/v1/chat/completions");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(init?.body as string)).toEqual({
      model: "m",
      max_tokens: 400,
      messages: [
        { role: "system", content: "be brief" },
        { role: "user", content: "boom" },
      ],
    });
    expect(new Headers(init?.headers).has("authorization")).toBe(false);
  });

  it("sends the key as a bearer token when there is one", async () => {
    configure({ AI_BASE_URL: "https://ai.test/v1", AI_MODEL: "m", AI_API_KEY: "k" });
    const fetched = answer({ choices: [{ message: { content: "ok" } }] });
    await complete("s", "u");
    expect(new Headers(fetched.mock.calls[0]![1]?.headers).get("authorization")).toBe(
      "Bearer k",
    );
  });

  it("throws an AiError for a failed status, no choices, empty content and a network failure", async () => {
    configure({ AI_BASE_URL: "https://ai.test/v1", AI_MODEL: "m" });
    answer({ error: "no" }, 500);
    await expect(complete("s", "u")).rejects.toBeInstanceOf(AiError);
    answer({ choices: [] });
    await expect(complete("s", "u")).rejects.toBeInstanceOf(AiError);
    answer({ choices: [{ message: { content: "   " } }] });
    await expect(complete("s", "u")).rejects.toBeInstanceOf(AiError);
    spyOn(globalThis, "fetch").mockRejectedValue(new Error("down"));
    await expect(complete("s", "u")).rejects.toBeInstanceOf(AiError);
  });
});

describe("GET /api/ai", () => {
  it("answers the model, or null when AI is off", async () => {
    signIn();
    configure({});
    expect(await (await call("GET", "/api/ai")).json()).toEqual({ model: null });
    configure({ AI_BASE_URL: "https://ai.test/v1", AI_MODEL: "m" });
    const response = await call("GET", "/api/ai");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ model: "m" });
  });
});
