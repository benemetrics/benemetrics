import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { modelsDev } from "../models-dev";

const text = { output: ["text"] };
const raw = {
  openai: {
    name: "OpenAI",
    npm: "@ai-sdk/openai",
    models: {
      "gpt-4o": { cost: { input: 2.5, output: 10 }, modalities: text },
      "text-embedding-3-small": {
        cost: { input: 0.02, output: 0 },
        modalities: { output: ["embedding"] },
      },
    },
  },
  openrouter: {
    name: "OpenRouter",
    npm: "@openrouter/ai-sdk-provider",
    api: "https://openrouter.ai/api/v1",
    models: {
      "openai/gpt-4o": { cost: { input: 2.5, output: 10 }, modalities: text },
      free: { modalities: text },
    },
  },
  fireworks: {
    name: "Fireworks AI",
    npm: "@ai-sdk/openai-compatible",
    api: "https://api.fireworks.ai/inference/v1/",
    models: {},
  },
  minimax: {
    name: "MiniMax",
    npm: "@ai-sdk/anthropic",
    api: "https://api.minimax.io/anthropic/v1",
    models: {},
  },
  bedrock: { name: "Amazon Bedrock", npm: "@ai-sdk/amazon-bedrock", models: {} },
  resource: {
    name: "Per resource",
    npm: "@ai-sdk/openai-compatible",
    api: "https://${RESOURCE}.test/v1",
    models: {},
  },
};

const serve = (body: unknown = raw) =>
  spyOn(globalThis, "fetch").mockImplementation((async () => Response.json(body)) as never);

afterEach(() => spyOn(globalThis, "fetch").mockRestore());

describe("models.dev catalog", () => {
  it("lists only the providers that speak chat completions, with their base URL, by name", async () => {
    serve();
    expect(await modelsDev().providers()).toEqual([
      { id: "fireworks", name: "Fireworks AI", baseUrl: "https://api.fireworks.ai/inference/v1/" },
      { id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1" },
      { id: "openrouter", name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1" },
    ]);
  });

  it("answers the text models of one provider with their price, and null for a model with none", async () => {
    serve();
    const catalog = modelsDev();
    expect(await catalog.models("openai")).toEqual([
      { id: "gpt-4o", inputPerMTok: 2.5, outputPerMTok: 10 },
    ]);
    expect(await catalog.models("openrouter")).toEqual([
      { id: "free", inputPerMTok: null, outputPerMTok: null },
      { id: "openai/gpt-4o", inputPerMTok: 2.5, outputPerMTok: 10 },
    ]);
  });

  it("is undefined for a provider it does not list", async () => {
    serve();
    expect(await modelsDev().models("bedrock")).toBeUndefined();
    expect(await modelsDev().models("nope")).toBeUndefined();
  });

  it("fetches once and answers from memory until the cache is stale", async () => {
    const fetched = serve();
    const catalog = modelsDev(60_000);
    await catalog.providers();
    await catalog.models("openai");
    await catalog.providers();
    expect(fetched).toHaveBeenCalledTimes(1);
    await modelsDev(0).providers();
    await modelsDev(0).providers();
    expect(fetched).toHaveBeenCalledTimes(3);
  });

  it("keeps answering the last catalog when a refresh fails, and is undefined before any success", async () => {
    const offline = spyOn(globalThis, "fetch").mockImplementation((async () => {
      throw new Error("offline");
    }) as never);
    const error = spyOn(console, "error").mockImplementation(() => undefined);
    const catalog = modelsDev(0, 0);
    expect(await catalog.providers()).toBeUndefined();
    offline.mockRestore();
    serve();
    expect(await catalog.providers()).toHaveLength(3);
    spyOn(globalThis, "fetch").mockImplementation(
      (async () => new Response("", { status: 500 })) as never,
    );
    expect(await catalog.providers()).toHaveLength(3);
    error.mockRestore();
  });

  it("does not call models.dev again right after a failure", async () => {
    const down = spyOn(globalThis, "fetch").mockImplementation((async () => {
      throw new Error("offline");
    }) as never);
    const error = spyOn(console, "error").mockImplementation(() => undefined);
    const catalog = modelsDev(0, 60_000);
    await catalog.providers();
    await catalog.models("openai");
    await catalog.providers();
    expect(down).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });

  it("skips a provider that lists no models instead of losing the whole catalog", async () => {
    serve({
      ...raw,
      bare: { name: "Bare", npm: "@ai-sdk/openai-compatible", api: "https://bare.test/v1" },
    });
    const catalog = modelsDev();
    expect((await catalog.providers())?.map(({ id }) => id)).toContain("bare");
    expect(await catalog.models("bare")).toEqual([]);
  });
});
