import snapshot from "./llm-prices.json";

const {
  prices,
  hosts,
}: { prices: Record<string, Record<string, number[]>>; hosts: Record<string, string> } = snapshot;

const systems: Record<string, string> = {
  gemini: "gcp.gemini",
  xai: "x_ai",
  "aws.bedrock": "amazon-bedrock",
  "azure.ai.openai": "azure",
  "azure.ai.inference": "azure",
  "gcp.vertex_ai": "google-vertex",
  "ibm.watsonx.ai": "watsonx",
};

export const providerOfHost = (host: string) => hosts[host] ?? host;

export const builtinPrice = (provider: string, model: string) => {
  const name = provider.toLowerCase();
  const models = prices[systems[name] ?? name] ?? {};
  const match = Object.keys(models)
    .filter(
      (known) =>
        model === known || new RegExp(`^${RegExp.escape(known)}-(\\d|latest$)`).test(model),
    )
    .sort((a, b) => b.length - a.length)[0];
  const [inputPerMTok, outputPerMTok] = models[match ?? ""] ?? [];
  return inputPerMTok === undefined || outputPerMTok === undefined
    ? undefined
    : { inputPerMTok, outputPerMTok };
};
