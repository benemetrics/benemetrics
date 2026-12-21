import { listedProviders, natives, type ModelsDev } from "../backend/models-dev";

const catalog = (await (await fetch("https://models.dev/api.json")).json()) as ModelsDev;
const prices: Record<string, Record<string, [number, number]>> = {};

for (const [id, { models }] of Object.entries(catalog))
  for (const [model, { cost }] of Object.entries(models ?? {}))
    if (cost?.input !== undefined && cost.output !== undefined)
      (prices[natives.find((native) => native.id === id)?.system ?? id] ??= {})[model] = [
        cost.input,
        cost.output,
      ];

const hosts: Record<string, string> = {};
for (const { id, system, baseUrl } of listedProviders(catalog))
  hosts[new URL(baseUrl).hostname] ??= system ?? id;

await Bun.write(
  new URL("../backend/domain/llm-prices.json", import.meta.url),
  `${JSON.stringify({ prices, hosts })}\n`,
);
