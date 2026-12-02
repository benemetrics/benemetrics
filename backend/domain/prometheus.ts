import { redis } from "bun";
import { appServiceDAO } from "db/dao/apps";
import { metrics, TOPICS } from "../nats";
import type { MetricSample } from "clickhouse";
import type { ScrapeConfig } from "shared/apps";
import { fetchEgress } from "./egress";
import { derivedCounters } from "./metrics-samples";

export interface ScrapedSample {
  metric: string;
  value: number;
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
    samples.push({
      metric: name,
      value,
      tags: Object.fromEntries(
        [
          ...(match[2] ?? "").matchAll(
            /([a-zA-Z_][a-zA-Z0-9_]*)="((?:[^"\\]|\\.)*)"/g,
          ),
        ].map((label) => [
          label[1]!,
          label[2]!.replace(/\\(\\|"|n)/g, (_, c: string) =>
            c === "n" ? "\n" : c,
          ),
        ]),
      ),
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
      dimension: "",
      tags: sample.tags,
      receivedAt,
    })),
  );
}

export function isScrapeDue(
  lastScrapeMs: number | null,
  nowMs: number,
  frequencySeconds: number,
): boolean {
  if (lastScrapeMs === null || !Number.isFinite(lastScrapeMs)) return true;
  return nowMs - lastScrapeMs >= (frequencySeconds - 5) * 1000;
}

export async function scrapeDueTargets(): Promise<void> {
  try {
    if (
      (await redis.send("SET", [
        "metrics:scraper:lock",
        crypto.randomUUID(),
        "PX",
        "55000",
        "NX",
      ])) !== "OK"
    )
      return;
    const now = Date.now();
    const due: { projectId: string; id: string; config: ScrapeConfig }[] = [];
    for (const row of await appServiceDAO.listScrapeTargets()) {
      const config = row.scrapeConfig;
      if (!config) continue;
      const dueKey = `metrics:scraper:due:${row.id}`;
      const last = await redis.get(dueKey).then(
        (raw) => (raw === null ? null : Number(raw)),
        () => null,
      );
      if (!isScrapeDue(last, now, config.frequency)) continue;
      await redis
        .send("SET", [dueKey, String(now), "EX", String(config.frequency)])
        .catch(() => {});
      due.push({ projectId: row.projectId, id: row.id, config });
    }
    const queue = due.values();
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
