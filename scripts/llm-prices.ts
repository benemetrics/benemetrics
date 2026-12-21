import { natives, type ModelsDev } from "../backend/models-dev";

const catalog = (await (await fetch("https://models.dev/api.json")).json()) as ModelsDev;
const prices: Record<string, Record<string, { inputPerMTok: number; outputPerMTok: number }>> = {};

for (const { id, system } of natives)
  for (const [model, { cost }] of Object.entries(catalog[id]?.models ?? {}))
    if (system && cost?.input !== undefined && cost.output !== undefined)
      (prices[system] ??= {})[model] = { inputPerMTok: cost.input, outputPerMTok: cost.output };

await Bun.write(
  new URL("../backend/domain/llm-prices.json", import.meta.url),
  `${JSON.stringify(prices)}\n`,
);
