import {
  describe, expect, it, spyOn,
  mock,
} from "bun:test";
import { aiConnectionDAO } from "db/dao/ai/connection";
import { AiError, complete } from "../ai";
import { call, signIn } from "./helpers";

const connection = { baseUrl: "https://ai.test/v1", model: "m", apiKey: null };

const answer = (body: unknown, status = 200) =>
  spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify(body), { status }),
  );

describe("complete", () => {
  it("posts the two messages to the chat completions URL, answers the trimmed content, and sends the key as a bearer token when there is one", async () => {
    {
      const fetched = answer({ choices: [{ message: { content: "  fix it\n" } }] });
      expect(await complete({ ...connection, baseUrl: "https://ai.test/v1/" }, "be brief", "boom")).toBe("fix it");
      const [url, init] = fetched.mock.calls[0]!;
      expect(url).toBe("https://ai.test/v1/chat/completions");
      expect(init?.method).toBe("POST");
      expect(JSON.parse(init?.body as string)).toEqual({
        model: "m",
        messages: [
          { role: "system", content: "be brief" },
          { role: "user", content: "boom" },
        ],
      });
      expect(new Headers(init?.headers).has("authorization")).toBe(false);
    }
    {
      mock.clearAllMocks();
      const fetched = answer({ choices: [{ message: { content: "ok" } }] });
      await complete({ ...connection, apiKey: "k" }, "s", "u");
      expect(new Headers(fetched.mock.calls[0]![1]?.headers).get("authorization")).toBe(
        "Bearer k",
      );
    }
  });

  it("reports the provider's own error text, says when the model ran out of tokens, and throws an AiError for a failed status, no choices, empty content and a network failure", async () => {
    {
      answer({ error: { type: "invalid_request_error", message: "model: unknown model" } }, 400);
      await expect(complete(connection, "s", "u")).rejects.toThrow("The AI endpoint answered 400: model: unknown model");
      spyOn(globalThis, "fetch").mockResolvedValue(new Response("<html>bad gateway</html>", { status: 502 }));
      await expect(complete(connection, "s", "u")).rejects.toThrow("The AI endpoint answered 502: <html>bad gateway</html>");
      spyOn(globalThis, "fetch").mockResolvedValue(new Response("x".repeat(500), { status: 500 }));
      await expect(complete(connection, "s", "u")).rejects.toThrow(`The AI endpoint answered 500: ${"x".repeat(200)}`);
    }
    {
      mock.clearAllMocks();
      answer({ choices: [{ finish_reason: "length", message: { content: null, reasoning: "thinking…" } }] });
      await expect(complete(connection, "s", "u")).rejects.toThrow(
        "The AI endpoint ran out of tokens before answering",
      );
    }
    {
      mock.clearAllMocks();
      answer({ error: "no" }, 500);
      await expect(complete(connection, "s", "u")).rejects.toBeInstanceOf(AiError);
      answer({ choices: [] });
      await expect(complete(connection, "s", "u")).rejects.toBeInstanceOf(AiError);
      answer({ choices: [{ message: { content: "   " } }] });
      await expect(complete(connection, "s", "u")).rejects.toBeInstanceOf(AiError);
      spyOn(globalThis, "fetch").mockRejectedValue(new Error("down"));
      await expect(complete(connection, "s", "u")).rejects.toBeInstanceOf(AiError);
    }
  });
});

const sse = (chunks: string[], init: ResponseInit = {}) =>
  spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(
      new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
          controller.close();
        },
      }),
      { headers: { "content-type": "text/event-stream" }, ...init },
    ),
  );
const data = (delta: object, finish: string | null = null) =>
  `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finish }] })}\n\n`;

describe("complete streaming", () => {
  it("asks for a stream, passes each answer delta on, ignores reasoning and comments, and answers the trimmed whole", async () => {
    const fetched = sse([
      ": keep-alive\n\n",
      data({ reasoning: "hmm" }),
      data({ content: "  Use a " }),
      data({ content: "guard.\n" }, "stop"),
      "data: [DONE]\n\n",
    ]);
    const deltas: string[] = [];
    expect(await complete(connection, "s", "u", (text) => deltas.push(text))).toBe("Use a guard.");
    expect(deltas).toEqual(["  Use a ", "guard.\n"]);
    expect(JSON.parse(fetched.mock.calls[0]![1]?.body as string).stream).toBe(true);
  });

  it("reads streamed events split across network chunks, still works when the provider answers JSON, and fails with the provider's message when the stream errors, only reasoned, had no answer or the status failed", async () => {
    {
      const event = data({ content: "whole" });
      sse([event.slice(0, 20), event.slice(20, 45), event.slice(45)]);
      const deltas: string[] = [];
      expect(await complete(connection, "s", "u", (text) => deltas.push(text))).toBe("whole");
      expect(deltas).toEqual(["whole"]);
    }
    {
      mock.clearAllMocks();
      answer({ choices: [{ message: { content: " fix " } }] });
      const deltas: string[] = [];
      expect(await complete(connection, "s", "u", (text) => deltas.push(text))).toBe("fix");
      expect(deltas).toEqual([" fix "]);
    }
    {
      mock.clearAllMocks();
      sse([data({ content: "part" }), `data: ${JSON.stringify({ error: { message: "upstream broke" } })}\n\n`]);
      const error = await complete(connection, "s", "u", () => {}).catch((cause: unknown) => cause);
      expect(error).toBeInstanceOf(AiError);
      expect((error as Error).message).toContain("upstream broke");
    }
    {
      mock.clearAllMocks();
      sse([data({ reasoning: "thinking" }, "length")]);
      await expect(complete(connection, "s", "u", () => {})).rejects.toThrow("ran out of tokens before answering");
      sse([data({}, "stop")]);
      await expect(complete(connection, "s", "u", () => {})).rejects.toThrow("answered without a message");
    }
    {
      mock.clearAllMocks();
      answer({ error: { message: "bad key" } }, 401);
      await expect(complete(connection, "s", "u", () => {})).rejects.toThrow("The AI endpoint answered 401: bad key");
    }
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
