import {
  afterEach, describe, expect, it,
  spyOn,
} from "bun:test";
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

const loaded = async (body: unknown = raw) => {
  serve(body);
  const catalog = modelsDev();
  await catalog.refresh();
  return catalog;
};

describe("models.dev catalog", () => {
  it("lists only the providers that speak chat completions, with their base URL, by name", async () => {
    expect((await loaded()).providers()).toEqual([
      { id: "fireworks", name: "Fireworks AI", baseUrl: "https://api.fireworks.ai/inference/v1/" },
      { id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1" },
      { id: "openrouter", name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1" },
    ]);
  });

  it("answers the text models of one provider with their price, and null for a model with none", async () => {
    const catalog = await loaded();
    expect(catalog.models("openai")).toEqual([
      { id: "gpt-4o", inputPerMTok: 2.5, outputPerMTok: 10 },
    ]);
    expect(catalog.models("openrouter")).toEqual([
      { id: "free", inputPerMTok: null, outputPerMTok: null },
      { id: "openai/gpt-4o", inputPerMTok: 2.5, outputPerMTok: 10 },
    ]);
  });

  it("is undefined for a provider it does not list", async () => {
    const catalog = await loaded();
    expect(catalog.models("bedrock")).toBeUndefined();
    expect(catalog.models("nope")).toBeUndefined();
  });

  it("never fetches when asked: it answers from memory, and is undefined until a refresh succeeds", async () => {
    const fetched = serve();
    const catalog = modelsDev();
    expect(catalog.providers()).toBeUndefined();
    expect(catalog.models("openai")).toBeUndefined();
    expect(catalog.prices()("openai", "gpt-4o")).toBeUndefined();
    expect(catalog.providerOfHost("api.openai.com")).toBe("api.openai.com");
    expect(fetched).not.toHaveBeenCalled();
    await catalog.refresh();
    await catalog.refresh();
    expect(fetched).toHaveBeenCalledTimes(2);
    expect(catalog.providers()).toHaveLength(3);
  });

  it("replaces the catalog only with one that was fetched and parsed, and keeps the last one otherwise", async () => {
    const error = spyOn(console, "error").mockImplementation(() => undefined);
    const catalog = await loaded();
    const failures = [
      async () => {
        throw new Error("offline");
      },
      async () => new Response("", { status: 500 }),
      async () => new Response("{not json", { status: 200 }),
      async () => Response.json(null),
      async () => Response.json({ openai: null }),
    ];
    for (const failure of failures) {
      spyOn(globalThis, "fetch").mockRestore();
      spyOn(globalThis, "fetch").mockImplementation(failure as never);
      await catalog.refresh();
      expect(catalog.providers()).toHaveLength(3);
      expect(catalog.prices()("openai", "gpt-4o")).toBeDefined();
    }
    expect(error).toHaveBeenCalledTimes(failures.length);

    spyOn(globalThis, "fetch").mockRestore();
    serve({ openai: { name: "OpenAI", npm: "@ai-sdk/openai", models: {} } });
    await catalog.refresh();
    expect(catalog.providers()).toEqual([{ id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1" }]);
    error.mockRestore();
  });

  it("skips a provider that lists no models instead of losing the whole catalog", async () => {
    const catalog = await loaded({
      ...raw,
      bare: { name: "Bare", npm: "@ai-sdk/openai-compatible", api: "https://bare.test/v1" },
    });
    expect(catalog.providers()?.map(({ id }) => id)).toContain("bare");
    expect(catalog.models("bare")).toEqual([]);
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
    const priceOf = async () => (await loaded(priced)).prices();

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
      const price = (
        await loaded({
          openai: {
            name: "OpenAI",
            npm: "@ai-sdk/openai",
            models: {
              "gpt-4o": { cost: { input: 2.5, output: 10, cache_read: 1.25 }, modalities: text },
              "gpt-4o-mini": model(0.15, 0.6),
            },
          },
        })
      ).prices();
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
      expect(modelsDev().prices()("openai", "gpt-4o")).toBeUndefined();
    });

    it("names a provider from the host of its endpoint, else by the host itself", async () => {
      const catalog = await loaded(priced);
      expect(catalog.providerOfHost("api.openai.com")).toBe("openai");
      expect(catalog.providerOfHost("generativelanguage.googleapis.com")).toBe("gcp.gemini");
      expect(catalog.providerOfHost("openrouter.ai")).toBe("openrouter");
      expect(catalog.providerOfHost("ai.test")).toBe("ai.test");
    });
  });
});
