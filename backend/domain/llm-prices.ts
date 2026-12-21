import snapshot from "./llm-prices.json";

const prices: Record<
  string,
  Record<string, { inputPerMTok: number; outputPerMTok: number }>
> = snapshot;

const systems: Record<string, string> = { gemini: "gcp.gemini", xai: "x_ai" };

export const builtinPrice = (provider: string, model: string) => {
  const name = provider.toLowerCase();
  const models = prices[systems[name] ?? name] ?? {};
  const match = Object.keys(models)
    .filter(
      (known) =>
        model === known || new RegExp(`^${RegExp.escape(known)}-(\\d|latest$)`).test(model),
    )
    .sort((a, b) => b.length - a.length)[0];
  return models[match ?? ""];
};
