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

// The text exposition format: comments and blank lines are skipped,
// `_bucket` histogram lines are skipped (cardinality), and so are series
// named like a metric derived from events (their values would be read as
// events). Everything else with a finite value becomes a sample. Labels become tags. Lines are
// consumed as they arrive and parsing stops at 1000 samples; leaving the
// loop early cancels a streamed source, so the rest is never downloaded.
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

// Streams the body as lines, so memory holds one line at a time whatever
// the target sends. A line past 64 KiB (no newline in sight) ends the read.
async function* linesOf(body: ReadableStream<Uint8Array>) {
  // `stream: true` keeps a multi-byte character split across chunks intact.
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
    // The URL is operator- or writer-controlled: every hop is egress-checked,
    // so a target that flips to metadata/link-local mid-redirect is refused.
    // The timeout also bounds the body read below.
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

// Due tracking lives in Redis so every replica shares one schedule: with a
// per-process map, N replicas would each scrape on their own cadence and
// multiply the effective frequency. The key expires with the interval, so a
// missing key simply means "due". The per-minute leader lock below still
// elects a single sweeper; the due keys make handovers exact.

export function isScrapeDue(
  lastScrapeMs: number | null,
  nowMs: number,
  frequencySeconds: number,
): boolean {
  if (lastScrapeMs === null || !Number.isFinite(lastScrapeMs)) return true;
  // The sweep runs on a per-minute cron, so a tick lands a few ms either side
  // of the interval; without slack, a tick just short of it skips a whole
  // minute and a 60s target is scraped every 2 minutes.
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
      try {
        await redis.send("SET", [
          dueKey,
          String(now),
          "EX",
          String(config.frequency),
        ]);
      } catch {
        // Claiming the slot is best-effort: the next tick retries.
      }
      due.push({ projectId: row.projectId, id: row.id, config });
    }
    // Ten at a time: one slow target (up to its 5s timeout) must not delay
    // the rest past their interval.
    await Promise.all(
      Array.from({ length: 10 }, async () => {
        for (let target; (target = due.shift());) {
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
