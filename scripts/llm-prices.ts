const source =
  "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";

const providers: Record<string, string> = {
  openai: "openai",
  anthropic: "anthropic",
  gemini: "gcp.gemini",
  mistral: "mistral_ai",
  xai: "x_ai",
  deepseek: "deepseek",
  groq: "groq",
  cohere_chat: "cohere",
  perplexity: "perplexity",
};

type Entry = {
  litellm_provider?: string;
  mode?: string;
  input_cost_per_token?: number;
  output_cost_per_token?: number;
};

const list = (await (await fetch(source)).json()) as Record<string, Entry>;
const prices: Record<string, Record<string, { inputPerMTok: number; outputPerMTok: number }>> = {};

for (const [key, entry] of Object.entries(list)) {
  const provider = providers[entry.litellm_provider ?? ""];
  if (
    !provider ||
    !["chat", "completion", "responses"].includes(entry.mode ?? "") ||
    typeof entry.input_cost_per_token !== "number" ||
    typeof entry.output_cost_per_token !== "number"
  )
    continue;
  const model = key.replace(`${entry.litellm_provider}/`, "");
  (prices[provider] ??= {})[model] = {
    inputPerMTok: Number((entry.input_cost_per_token * 1e6).toFixed(6)),
    outputPerMTok: Number((entry.output_cost_per_token * 1e6).toFixed(6)),
  };
}

await Bun.write(
  new URL("../backend/domain/llm-prices.json", import.meta.url),
  `${JSON.stringify(prices)}\n`,
);
