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

  describe("prices", () => {
    const model = (input: number, output: number) => ({
      cost: { input, output },
      modalities: text,
    });
    const priced = {
      openai: {
        name: "OpenAI",
        npm: "@ai-sdk/openai",
        models: { "gpt-4o": model(2.5, 10), "gpt-4o-mini": model(0.15, 0.6) },
      },
      anthropic: {
        name: "Anthropic",
        npm: "@ai-sdk/anthropic",
        models: { "claude-sonnet-4-6": model(3, 15) },
      },
      google: {
        name: "Google",
        npm: "@ai-sdk/google",
        models: { "gemini-2.5-flash": model(0.3, 2.5) },
      },
      xai: { name: "xAI", npm: "@ai-sdk/xai", models: { "grok-4.3": model(1.25, 2.5) } },
      openrouter: {
        name: "OpenRouter",
        npm: "@openrouter/ai-sdk-provider",
        api: "https://openrouter.ai/api/v1",
        models: { "openai/gpt-4o": model(2.5, 10) },
      },
      azure: { name: "Azure", npm: "@ai-sdk/azure", models: { "gpt-4o": model(2.75, 11) } },
      "amazon-bedrock": {
        name: "Bedrock",
        npm: "@ai-sdk/amazon-bedrock",
        models: { "jp.anthropic.claude-opus-4-7": model(5, 25) },
      },
      "google-vertex": {
        name: "Vertex",
        npm: "@ai-sdk/google-vertex",
        models: { "claude-sonnet-4-6@default": model(3, 15) },
      },
    };
    const priceOf = async () => {
      serve(priced);
      return modelsDev().prices();
    };

    it("prices a model by its provider and its exact name, per million tokens, a dated or latest variant by the longest listed name, and keeps each provider's own price, whichever name it goes by", async () => {
      const price = await priceOf();
      expect(price("openai", "gpt-4o")).toEqual({ inputPerMTok: 2.5, outputPerMTok: 10 });
      expect(price("OpenAI", "gpt-4o")).toEqual({ inputPerMTok: 2.5, outputPerMTok: 10 });

      expect(price("openai", "gpt-4o-mini-2099-01-01")).toEqual(price("openai", "gpt-4o-mini"));
      expect(price("openai", "gpt-4o-2099-01-01")).toEqual(price("openai", "gpt-4o"));
      expect(price("openai", "gpt-4o-latest")).toEqual(price("openai", "gpt-4o"));
      expect(price("openai", "gpt-4o-audio-preview-x")).toBeUndefined();

      expect(price("anthropic", "claude-sonnet-4-6")).toBeDefined();
      expect(price("openai", "claude-sonnet-4-6")).toBeUndefined();
      expect(price("azure", "gpt-4o")).toEqual({ inputPerMTok: 2.75, outputPerMTok: 11 });
      expect(price("openrouter", "openai/gpt-4o")).toBeDefined();

      expect(price("gcp.gemini", "gemini-2.5-flash")).toBeDefined();
      expect(price("gemini", "gemini-2.5-flash")).toEqual(price("gcp.gemini", "gemini-2.5-flash"));
      expect(price("xai", "grok-4.3")).toEqual(price("x_ai", "grok-4.3"));
      expect(price("azure.ai.openai", "gpt-4o")).toEqual(price("azure", "gpt-4o"));
      expect(price("gcp.vertex_ai", "claude-sonnet-4-6@default")).toBeDefined();
      expect(price("aws.bedrock", "jp.anthropic.claude-opus-4-7")).toBeDefined();
    });

    it("carries the cache-read price of a model that lists one", async () => {
      serve({
        openai: {
          name: "OpenAI",
          npm: "@ai-sdk/openai",
          models: {
            "gpt-4o": { cost: { input: 2.5, output: 10, cache_read: 1.25 }, modalities: text },
            "gpt-4o-mini": model(0.15, 0.6),
          },
        },
      });
      const price = await modelsDev().prices();
      expect(price("openai", "gpt-4o")).toEqual({
        inputPerMTok: 2.5,
        outputPerMTok: 10,
        cacheReadPerMTok: 1.25,
      });
      expect(price("openai", "gpt-4o-mini")?.cacheReadPerMTok).toBeUndefined();
    });

    it("is undefined for an unknown provider or model, or while the catalog is unavailable", async () => {
      const price = await priceOf();
      expect(price("my-gateway", "gpt-4o")).toBeUndefined();
      expect(price("openai", "no-such-model")).toBeUndefined();
      expect(price("", "gpt-4o")).toBeUndefined();
      spyOn(globalThis, "fetch").mockRestore();
      spyOn(globalThis, "fetch").mockImplementation((async () => {
        throw new Error("offline");
      }) as never);
      const error = spyOn(console, "error").mockImplementation(() => undefined);
      expect((await modelsDev().prices())("openai", "gpt-4o")).toBeUndefined();
      error.mockRestore();
    });

    it("names a provider from the host of its endpoint, else by the host itself", async () => {
      serve(priced);
      const catalog = modelsDev();
      expect(await catalog.providerOfHost("api.openai.com")).toBe("openai");
      expect(await catalog.providerOfHost("generativelanguage.googleapis.com")).toBe("gcp.gemini");
      expect(await catalog.providerOfHost("openrouter.ai")).toBe("openrouter");
      expect(await catalog.providerOfHost("ai.test")).toBe("ai.test");
    });
  });
});
