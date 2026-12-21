const providers: Record<string, string> = {
  openai: "openai",
  anthropic: "anthropic",
  google: "gcp.gemini",
  mistral: "mistral_ai",
  xai: "x_ai",
  deepseek: "deepseek",
  groq: "groq",
  cohere: "cohere",
  perplexity: "perplexity",
};

type Catalog = Record<
  string,
  { models: Record<string, { cost?: { input?: number; output?: number } }> }
>;

const catalog = (await (await fetch("https://models.dev/api.json")).json()) as Catalog;
const prices: Record<string, Record<string, { inputPerMTok: number; outputPerMTok: number }>> = {};

for (const [id, provider] of Object.entries(providers))
  for (const [model, { cost }] of Object.entries(catalog[id]?.models ?? {}))
    if (cost?.input !== undefined && cost.output !== undefined)
      (prices[provider] ??= {})[model] = { inputPerMTok: cost.input, outputPerMTok: cost.output };

await Bun.write(
  new URL("../backend/domain/llm-prices.json", import.meta.url),
  `${JSON.stringify(prices)}\n`,
);
