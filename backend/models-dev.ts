export const natives = [
  { id: "openai", system: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1" },
  {
    id: "anthropic",
    system: "anthropic",
    name: "Anthropic",
    baseUrl: "https://api.anthropic.com/v1",
  },
  {
    id: "google",
    system: "gcp.gemini",
    name: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
  },
  { id: "mistral", system: "mistral_ai", name: "Mistral", baseUrl: "https://api.mistral.ai/v1" },
  { id: "xai", system: "x_ai", name: "xAI", baseUrl: "https://api.x.ai/v1" },
  { id: "deepseek", system: "deepseek", name: "DeepSeek", baseUrl: "https://api.deepseek.com" },
  { id: "groq", system: "groq", name: "Groq", baseUrl: "https://api.groq.com/openai/v1" },
  {
    id: "cohere",
    system: "cohere",
    name: "Cohere",
    baseUrl: "https://api.cohere.com/compatibility/v1",
  },
  {
    id: "perplexity",
    system: "perplexity",
    name: "Perplexity",
    baseUrl: "https://api.perplexity.ai",
  },
  { id: "togetherai", name: "Together AI", baseUrl: "https://api.together.xyz/v1" },
  { id: "cerebras", name: "Cerebras", baseUrl: "https://api.cerebras.ai/v1" },
  { id: "deepinfra", name: "DeepInfra", baseUrl: "https://api.deepinfra.com/v1/openai" },
];

export type ModelsDev = Record<
  string,
  {
    name: string;
    npm?: string;
    api?: string;
    models: Record<
      string,
      { cost?: { input?: number; output?: number; cache_read?: number }; modalities?: { output?: string[] } }
    >;
  }
>;

export const listedProviders = (raw: ModelsDev) =>
  [
    ...natives.filter(({ id }) => raw[id]),
    ...Object.entries(raw)
      .filter(
        ([id, { npm, api }]) =>
          !natives.some((native) => native.id === id) &&
          ["@ai-sdk/openai-compatible", "@ai-sdk/openai", "@openrouter/ai-sdk-provider"].includes(npm ?? "") &&
          api &&
          !api.includes("{"),
      )
      .map(
        ([id, { name, api }]): { id: string; system?: string; name: string; baseUrl: string } => ({
          id,
          name,
          baseUrl: api!,
        }),
      ),
  ]
    .filter((one, at, all) => all.findIndex((other) => other.baseUrl === one.baseUrl) === at)
    .sort((a, b) => a.name.localeCompare(b.name));

export type ModelPrice = {
  inputPerMTok: number;
  outputPerMTok: number;
  cacheReadPerMTok?: number;
};

const parse = (raw: ModelsDev) => {
  const listed = listedProviders(raw);
  return {
    providers: listed.map(({ id, name, baseUrl }) => ({ id, name, baseUrl })),
    hosts: new Map(
      [...listed]
        .reverse()
        .map(({ id, system, baseUrl }) => [new URL(baseUrl).hostname, system ?? id]),
    ),
    prices: new Map(
      Object.entries(raw).map(([id, { models }]) => [
        natives.find((native) => native.id === id)?.system ?? id,
        Object.entries(models ?? {}).flatMap(([model, { cost }]) =>
          cost?.input !== undefined && cost.output !== undefined
            ? [
                [
                  model,
                  {
                    inputPerMTok: cost.input,
                    outputPerMTok: cost.output,
                    cacheReadPerMTok: cost.cache_read,
                  } as ModelPrice,
                ] as const,
              ]
            : [],
        ),
      ]),
    ),
    models: new Map(
      listed.map(({ id }) => [
        id,
        Object.entries(raw[id]!.models ?? {})
          .filter(([, { modalities }]) => modalities?.output?.includes("text"))
          .map(([model, { cost }]) => {
            const priced = cost?.input !== undefined && cost.output !== undefined;
            return {
              id: model,
              inputPerMTok: priced ? cost.input : null,
              outputPerMTok: priced ? cost.output : null,
            };
          })
          .sort((a, b) => a.id.localeCompare(b.id)),
      ]),
    ),
  };
};

export const modelsDev = (ttlMs = 24 * 3_600_000, retryMs = 60_000) => {
  let loaded: { at: number; catalog: ReturnType<typeof parse> } | undefined;
  let failedAt = 0;

  const current = async () => {
    if ((!loaded || Date.now() - loaded.at >= ttlMs) && Date.now() - failedAt >= retryMs)
      try {
        const response = await fetch("https://models.dev/api.json", {
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) throw new Error(`models.dev answered ${response.status}`);
        loaded = { at: Date.now(), catalog: parse((await response.json()) as ModelsDev) };
      } catch (error) {
        failedAt = Date.now();
        console.error("[models.dev]", error);
      }
    return loaded?.catalog;
  };

  return {
    providers: async () => (await current())?.providers,
    models: async (providerId: string) => (await current())?.models.get(providerId),
    providerOfHost: async (host: string) => (await current())?.hosts.get(host) ?? host,
    prices: async () => {
      const prices = (await current())?.prices;
      return (provider: string, model: string) => {
        const name = provider.toLowerCase();
        const models = prices?.get(
            ({
              gemini: "gcp.gemini",
              xai: "x_ai",
              "aws.bedrock": "amazon-bedrock",
              "azure.ai.openai": "azure",
              "azure.ai.inference": "azure",
              "gcp.vertex_ai": "google-vertex",
              "ibm.watsonx.ai": "watsonx",
            } as Record<string, string>)[name] ?? name,
          ) ?? [];
        return models
          .filter(
            ([known]) =>
              model === known || new RegExp(`^${RegExp.escape(known)}-(\\d|latest$)`).test(model),
          )
          .sort(([a], [b]) => b.length - a.length)[0]?.[1];
      };
    },
  };
};

export const catalog = modelsDev();
