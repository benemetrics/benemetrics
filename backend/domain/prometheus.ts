import { appServiceDAO } from "db/dao/apps";
import { metrics, nats, TOPICS } from "../nats";
import type { MetricSample } from "clickhouse";
import type { ScrapeConfig } from "shared/apps";
import { fetchEgress } from "./egress";
import { derivedCounters } from "./metrics-samples";

export interface ScrapedSample {
  metric: string;
  value: number;
  dimension: string;
  tags: Record<string, string>;
}

export async function parsePrometheusText(
  lines: Iterable<string> | AsyncIterable<string>,
  prefixes: string[] = [],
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
    if (samples.length >= 1000) break;
  }
  return samples;
}

async function* linesOf(body: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  let pending = "";
  for await (const chunk of body) {
    const lines = (pending + decoder.decode(chunk, { stream: true })).split(
      "\n",
    );
    pending = lines.pop()!;
    if (pending.length > 64 * 1024) throw new Error("scrape line too long");
    yield* lines;
  }
  yield pending + decoder.decode();
}

async function scrapeTarget(target: {
  projectId: string;
  id: string;
  config: ScrapeConfig;
}): Promise<void> {
  let samples: ScrapedSample[];
  try {
    const response = await fetchEgress(target.config.url, {
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok || !response.body) return;
    samples = await parsePrometheusText(
      linesOf(response.body),
      target.config.prefixes,
    );
  } catch {
    return;
  }
  if (samples.length === 0) return;
  const receivedAt = new Date().toISOString();
  const eventId = crypto.randomUUID();
  metrics.push(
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
  // The performance page's cards can show scraped metrics.
  void nats.publish(`${TOPICS.METRICS}.${target.projectId}.${target.id}`);
}

export async function scrapeDueTargets(): Promise<void> {
  try {
    const queue = (await appServiceDAO.claimDueScrapes()).values();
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
  } catch (err) {
    console.error(
      "[metrics] scrape sweep failed:",
      err instanceof Error ? err.message : err,
    );
  }
}

export function startMetricsScraper() {
  return Bun.cron(
    process.env.METRICS_SCRAPER_CRON ?? "* * * * *",
    scrapeDueTargets,
  ).unref();
}
