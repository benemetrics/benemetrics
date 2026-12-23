import { labelSet, maxSamples, reservedMetrics, type ParsedSample } from "./metrics-samples";

export function parsePrometheusText(
  lines: Iterable<string>,
  limit = maxSamples,
): ParsedSample[] {
  const samples: ParsedSample[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match =
      /^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{((?:[^"\\{}]|"(?:[^"\\]|\\.)*")*)\})?\s+([^\s]+)(?:\s+\d+)?\s*$/.exec(
        trimmed,
      );
    if (!match) continue;
    const name = match[1]!;
    if (name.endsWith("_bucket") || reservedMetrics.includes(name)) continue;
    const value = Number(match[3]);
    if (!Number.isFinite(value)) continue;
    const labels = [
      ...(match[2] ?? "").matchAll(
        /([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"/g,
      ),
    ].map((label): [string, string] => [
      label[1]!,
      label[2]!.replace(/\\(\\|"|n)/g, (_, c: string) =>
        c === "n" ? "\n" : c,
      ),
    ]);
    samples.push({ metric: name, value, ...labelSet(labels) });
    if (samples.length >= limit) break;
  }
  return samples;
}
