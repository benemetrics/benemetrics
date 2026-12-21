const natives = [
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

type Catalog = Record<
  string,
  {
    name: string;
    npm?: string;
    api?: string;
    models: Record<
      string,
      { cost?: { input?: number; output?: number }; modalities?: { output?: string[] } }
    >;
  }
>;

const catalog = (await (await fetch("https://models.dev/api.json")).json()) as Catalog;

const providers: { id: string; system?: string; name: string; baseUrl: string }[] = [
  ...natives,
  ...Object.entries(catalog)
    .filter(
      ([id, { npm, api }]) =>
        !natives.some((native) => native.id === id) &&
        ["@ai-sdk/openai-compatible", "@ai-sdk/openai", "@openrouter/ai-sdk-provider"].includes(
          npm ?? "",
        ) &&
        api &&
        !api.includes("{"),
    )
    .map(([id, { name, api }]) => ({ id, name, baseUrl: api! })),
]
  .filter(
    (provider, index, all) =>
      all.findIndex((other) => other.baseUrl === provider.baseUrl) === index,
  )
  .sort((a, b) => a.name.localeCompare(b.name));

const prices: Record<string, Record<string, { inputPerMTok: number; outputPerMTok: number }>> = {};
const choices = [];

for (const { id, system, name, baseUrl } of providers) {
  const models = Object.entries(catalog[id]?.models ?? {});
  for (const [model, { cost }] of models)
    if (system && cost?.input !== undefined && cost.output !== undefined)
      (prices[system] ??= {})[model] = { inputPerMTok: cost.input, outputPerMTok: cost.output };
  choices.push({
    name,
    baseUrl,
    models: models
      .filter(([, { modalities }]) => modalities?.output?.includes("text"))
      .map(([model]) => model)
      .sort(),
  });
}

await Bun.write(
  new URL("../backend/domain/llm-prices.json", import.meta.url),
  `${JSON.stringify(prices)}\n`,
);
await Bun.write(
  new URL("../frontend/src/lib/ai-providers.json", import.meta.url),
  `${JSON.stringify(choices)}\n`,
);
