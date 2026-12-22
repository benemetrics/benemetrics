import { afterEach, beforeEach, describe, expect, it, spyOn, mock } from "bun:test";
import { AiError, complete } from "../ai";
import { catalog } from "../models-dev";

const connection = { baseUrl: "https://ai.test/v1", model: "m", apiKey: null };

type Span = {
  traceId: string;
  spanId: string;
  name: string;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  status?: { code: number; message?: string };
  attributes: { key: string; value: Record<string, string> }[];
};

function provider(reply: () => Response) {
  const sent: { url: string; init: RequestInit }[] = [];
  const fetched = spyOn(globalThis, "fetch").mockImplementation((async (
    url: string,
    init: RequestInit,
  ) => {
    if (!url.includes("/otlp/v1/traces")) return reply();
    sent.push({ url, init });
    return new Response("{}");
  }) as never);
  const span = () => {
    const body = JSON.parse(sent[0]!.init.body as string);
    return body.resourceSpans[0].scopeSpans[0].spans[0] as Span;
  };
  const attributes = () =>
    Object.fromEntries(
      span().attributes.map(({ key, value }) => [key, Object.values(value)[0]]),
    );
  return { fetched, sent, span, attributes };
}

const ok = (body: unknown) => () => new Response(JSON.stringify(body));

describe("completion tracking", () => {
  beforeEach(() => {
    process.env.SENTRY_DSN_AI = "http://abc@bm.test:8080/7";
    spyOn(catalog, "providerOfHost").mockImplementation(
      async (host) =>
        ({
          "api.openai.com": "openai",
          "generativelanguage.googleapis.com": "gcp.gemini",
          "openrouter.ai": "openrouter",
        })[host] ?? host,
    );
  });
  afterEach(() => {
    delete process.env.SENTRY_DSN_AI;
  });

  it("sends one gen_ai span to the AI app the DSN names, with the model, tokens and messages, naming a well-known endpoint by its OpenTelemetry provider, and the issue, its app and the attempt in one trace", async () => {
    {
      const { sent, span, attributes } = provider(
        ok({
          model: "m-2026",
          usage: { prompt_tokens: 120, completion_tokens: 30 },
          choices: [{ message: { content: "fix it" } }],
        }),
      );
      await complete(connection, "be brief", "boom");

      expect(sent).toHaveLength(1);
      expect(sent[0]!.url).toBe(
        "http://bm.test:8080/api/7/otlp/v1/traces?sentry_key=abc",
      );
      expect(sent[0]!.init.method).toBe("POST");
      expect(new Headers(sent[0]!.init.headers).get("content-type")).toBe(
        "application/json",
      );
      expect(span().traceId).toMatch(/^[0-9a-f]{32}$/);
      expect(span().spanId).toMatch(/^[0-9a-f]{16}$/);
      expect(
        BigInt(span().endTimeUnixNano) >= BigInt(span().startTimeUnixNano),
      ).toBe(true);
      expect(attributes()).toMatchObject({
        "gen_ai.operation.name": "chat",
        "gen_ai.provider.name": "ai.test",
        "gen_ai.request.model": "m",
        "gen_ai.response.model": "m-2026",
        "gen_ai.usage.input_tokens": "120",
        "gen_ai.usage.output_tokens": "30",
        "benemetrics.feature": "issue-suggestion",
      });
      expect(JSON.parse(attributes()["gen_ai.input.messages"]!)).toEqual([
        { role: "system", parts: [{ type: "text", content: "be brief" }] },
        { role: "user", parts: [{ type: "text", content: "boom" }] },
      ]);
      expect(JSON.parse(attributes()["gen_ai.output.messages"]!)).toEqual([
        { role: "assistant", parts: [{ type: "text", content: "fix it" }] },
      ]);
      expect(span().status).toBeUndefined();
    }
    {
      mock.clearAllMocks();
      const { sent } = provider(ok({ choices: [{ message: { content: "ok" } }] }));
      for (const baseUrl of [
        "https://api.openai.com/v1",
        "https://generativelanguage.googleapis.com/v1beta/openai",
        "https://openrouter.ai/api/v1",
      ])
        await complete({ ...connection, baseUrl }, "s", "u");
      expect(
        sent.map(
          ({ init }) =>
            JSON.parse(init.body as string).resourceSpans[0].scopeSpans[0].spans[0].attributes.find(
              (entry: { key: string }) => entry.key === "gen_ai.provider.name",
            ).value.stringValue,
        ),
      ).toEqual(["openai", "gcp.gemini", "openrouter"]);
    }
    {
      mock.clearAllMocks();
      const { span, attributes } = provider(ok({ choices: [{ message: { content: "ok" } }] }));
      await complete(connection, "s", "u", undefined, {
        id: "0197d2a4-5b1e-7c3a-8f21-9a6b3c4d5e6f",
        appId: "app-1",
        issueId: "issue-1",
        attempt: 2,
        source: "web",
        userId: "u1",
      });

      expect(span().traceId).toBe("0197d2a45b1e7c3a8f219a6b3c4d5e6f");
      expect(attributes()).toMatchObject({
        "benemetrics.app.id": "app-1",
        "benemetrics.issue.id": "issue-1",
        "gen_ai.conversation.id": "issue-1",
        "benemetrics.attempt": "2",
        "benemetrics.source": "web",
        "user.id": "u1",
      });
    }
  });

  it("records the reasoning tokens and why the model stopped, the finish reason and tokens of a streamed answer, and marks a failed call as an error with the provider's reason", async () => {
    {
      const { attributes } = provider(
        ok({
          usage: {
            prompt_tokens: 10,
            completion_tokens: 90,
            completion_tokens_details: { reasoning_tokens: 70 },
          },
          choices: [{ finish_reason: "length", message: { content: "cut" } }],
        }),
      );
      await complete(connection, "s", "u");

      expect(attributes()["gen_ai.usage.reasoning.output_tokens"]).toBe("70");
      expect(attributes()["gen_ai.response.finish_reasons"] as unknown).toEqual({
        values: [{ stringValue: "length" }],
      });
    }
    {
      mock.clearAllMocks();
      const chunks = [
        { choices: [{ delta: { content: "ok" } }] },
        { choices: [{ delta: {}, finish_reason: "stop" }] },
      ]
        .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
        .join("");
      const { attributes } = provider(
        () => new Response(chunks, { headers: { "content-type": "text/event-stream" } }),
      );
      await complete(connection, "s", "u", () => {});
      expect(attributes()["gen_ai.response.finish_reasons"] as unknown).toEqual({
        values: [{ stringValue: "stop" }],
      });
    }
    {
      mock.clearAllMocks();
      const { span, attributes } = provider(
        () =>
          new Response(JSON.stringify({ error: { message: "unknown model" } }), {
            status: 400,
          }),
      );
      await expect(complete(connection, "s", "u")).rejects.toThrow("unknown model");

      expect(span().status).toEqual({
        code: 2,
        message: "The AI endpoint answered 400: unknown model",
      });
      expect(attributes()["error.type"]).toBe("AiError");
      expect(attributes()["gen_ai.output.messages"]).toBeUndefined();
    }
    {
      mock.clearAllMocks();
      const chunks = [
        { choices: [{ delta: { content: "fix" } }] },
        { choices: [{ delta: { content: " it" }, finish_reason: "stop" }] },
        { choices: [], usage: { prompt_tokens: 9, completion_tokens: 2 } },
      ]
        .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
        .join("");
      const { attributes } = provider(
        () =>
          new Response(`${chunks}data: [DONE]\n\n`, {
            headers: { "content-type": "text/event-stream" },
          }),
      );
      expect(await complete(connection, "s", "u", () => {})).toBe("fix it");

      expect(attributes()["gen_ai.usage.input_tokens"]).toBe("9");
      expect(attributes()["gen_ai.usage.output_tokens"]).toBe("2");
      expect(JSON.parse(attributes()["gen_ai.output.messages"]!)).toEqual([
        { role: "assistant", parts: [{ type: "text", content: "fix it" }] },
      ]);
    }
  });

  it("reports an unusable base URL as the AI error it is", async () => {
    const { sent } = provider(ok({}));
    await expect(
      complete({ ...connection, baseUrl: "not a url" }, "s", "u"),
    ).rejects.toBeInstanceOf(AiError);
    expect(sent).toHaveLength(1);
  });

  it("asks a streaming provider for its token usage only while tracking", async () => {
    const stream = () =>
      new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n', {
        headers: { "content-type": "text/event-stream" },
      });
    const { fetched } = provider(stream);
    const requested = () =>
      JSON.parse(fetched.mock.calls[0]![1]?.body as string);
    await complete(connection, "s", "u", () => {});
    expect(requested().stream_options).toEqual({ include_usage: true });

    delete process.env.SENTRY_DSN_AI;
    fetched.mockClear();
    await complete(connection, "s", "u", () => {});
    expect(requested().stream_options).toBeUndefined();
  });

  it("logs an AI app that refuses the trace", async () => {
    const { fetched } = provider(ok({ choices: [{ message: { content: "ok" } }] }));
    fetched.mockImplementation((async (url: string) =>
      url.includes("/otlp/v1/traces")
        ? new Response("{}", { status: 401 })
        : ok({ choices: [{ message: { content: "ok" } }] })()) as never);
    const logged = spyOn(console, "error").mockImplementation(() => {});
    await complete(connection, "s", "u");
    await Bun.sleep(0);
    expect(logged.mock.calls.flat().join(" ")).toContain("401");
  });

  it("never fails the answer when the span cannot be built", async () => {
    provider(ok({ choices: [{ message: { content: "ok" } }] }));
    const logged = spyOn(console, "error").mockImplementation(() => {});
    spyOn(URL, "parse").mockImplementationOnce(() => {
      throw new Error("cannot serialise");
    });
    expect(await complete(connection, "s", "u")).toBe("ok");
    expect(logged.mock.calls.flat().join(" ")).toContain("[ai-tracking]");
  });

  it("sends nothing without a DSN", async () => {
    delete process.env.SENTRY_DSN_AI;
    const { sent } = provider(ok({ choices: [{ message: { content: "ok" } }] }));
    await complete(connection, "s", "u");
    expect(sent).toHaveLength(0);
  });

  it("still answers when the AI app cannot be reached, or the DSN is malformed", async () => {
    const reply = ok({ choices: [{ message: { content: "ok" } }] });
    const { fetched } = provider(reply);
    fetched.mockImplementation((async (url: string) => {
      if (!url.includes("/otlp/v1/traces")) return reply();
      throw new Error("down");
    }) as never);
    expect(await complete(connection, "s", "u")).toBe("ok");

    process.env.SENTRY_DSN_AI = "not a dsn";
    expect(await complete(connection, "s", "u")).toBe("ok");
  });
});
