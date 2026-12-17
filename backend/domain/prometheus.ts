import { appServiceDAO } from "db/dao/apps";
import { metrics, TOPICS } from "../nats";
import type { MetricSample } from "clickhouse";
import type { ScrapeConfig } from "shared/apps";
import { fetchEgress } from "./egress";
import { derivedCounters } from "./metrics-samples";
import { observability } from "../observability";

export interface ScrapedSample {
  metric: string;
  value: number;
  dimension: string;
  tags: Record<string, string>;
}

export async function parsePrometheusText(
  lines: Iterable<string> | AsyncIterable<string>,
  prefixes: string[] = [],
  limit = 1000,
): Promise<ScrapedSample[]> {
  const samples: ScrapedSample[] = [];
  for await (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match =
      /^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{((?:[^"\\{}]|"(?:[^"\\]|\\.)*")*)\})?\s+([^\s]+)(?:\s+\d+)?\s*$/.exec(
        trimmed,
      );
    if (!match) continue;
    const name = match[1]!;
    if (
      name.endsWith("_bucket") ||
      [...derivedCounters, "duration", "failure_rate"].includes(name)
    )
      continue;
    if (prefixes.length > 0 && !prefixes.some((p) => name.startsWith(p)))
      continue;
    const value = Number(match[3]);
    if (!Number.isFinite(value)) continue;
    const labels = [
      ...(match[2] ?? "").matchAll(
        /([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"/g,
      ),
    ]
      .map((label): [string, string] => [
        label[1]!,
        label[2]!.replace(/\\(\\|"|n)/g, (_, c: string) =>
          c === "n" ? "\n" : c,
        ),
      ])
      .sort(([a], [b]) => (a < b ? -1 : 1));
    samples.push({
      metric: name,
      value,
      // The label set is the series' identity. The store keeps one row per
      // metric, dimension and scrape, so without it every series of a
      // metric would collapse into one.
      dimension: labels
        .map(([key, label]) => `${key}=${JSON.stringify(label)}`)
        .join(","),
      tags: Object.fromEntries(labels),
    });
    if (samples.length >= limit) break;
  }
  return samples;
}

export async function* linesOf(body: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  let pending = "";
  let bytes = 0;
  for await (const chunk of body) {
    let start = 0;
    for (let i = 0; i <= chunk.length; i++) {
      if (i < chunk.length && chunk[i] !== 10) continue;
      bytes += i - start;
      if (bytes > 64 * 1024) throw new Error("scrape line too long");
      pending += decoder.decode(chunk.subarray(start, i), { stream: true });
      if (i < chunk.length) {
        yield pending + decoder.decode();
        pending = "";
        bytes = 0;
      }
      start = i + 1;
    }
  }
  yield pending + decoder.decode();
}

export async function pushSamples(
  target: { projectId: string; id: string },
  samples: ScrapedSample[],
): Promise<void> {
  if (samples.length === 0) return;
  const receivedAt = new Date().toISOString();
  const eventId = crypto.randomUUID();
  await metrics.push(
    TOPICS.METRICS,
    samples.map((sample): MetricSample => ({
      projectId: target.projectId,
      appId: target.id,
      eventId,
      metric: sample.metric,
      value: sample.value,
      dimension: sample.dimension,
      tags: sample.tags,
      receivedAt,
    })),
  );
}

async function scrapeTarget(target: {
  projectId: string;
  id: string;
  config: ScrapeConfig;
}): Promise<void> {
  const response = await fetchEgress(target.config.url, {
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok || !response.body)
    throw new Error(`HTTP ${response.status}`);
  const samples = await parsePrometheusText(
    linesOf(response.body),
    target.config.prefixes,
  );
  await pushSamples(target, samples);
}

export async function scrapeDueTargets(): Promise<void> {
  try {
    // A claim of up to 200 at a time, until one comes back short.
    for (let claimed = 200; claimed === 200; ) {
      const targets = await appServiceDAO.claimDueScrapes();
      claimed = targets.length;
      const queue = targets.values();
      await Promise.all(
        Array.from({ length: 10 }, async () => {
          for (const target of queue) {
            await scrapeTarget(target).catch((err) => {
              console.error(
                `[metrics] scrape failed for ${target.id}:`,
                err instanceof Error ? err.message : err,
              );
            });
          }
        }),
      );
    }
  } catch (err) {
    console.error(
      "[metrics] scrape sweep failed:",
      err instanceof Error ? err.message : err,
    );
    observability.report(err);
  }
}

export function startMetricsScraper() {
  return Bun.cron(
    process.env.METRICS_SCRAPER_CRON ?? "* * * * *",
    scrapeDueTargets,
  ).unref();
}
