import type { FlagResults } from "shared/feature-flags";
import { flagExposureDAO } from "clickhouse/dao/flag-exposures";
import { flagMetricDAO } from "clickhouse/dao/flag-metrics";
import type { FeatureFlagRow } from "db/dao/feature-flags";
import { chQuery } from "clickhouse/client";
import { raw } from "clickhouse/params";
import { flagExposures } from "clickhouse/schema/flag-exposures";
import { flagMetrics } from "clickhouse/schema/flag-metrics";

type VariantStats = FlagResults["variants"][number];

// Two-sided z for the fixed 95% confidence level.
const Z = 1.96;

// The baseline arm is the variant whose value equals the flag default —
// keys are opaque user input and carry no meaning. JSON compares on parsed,
// key-sorted values so formatting differences don't matter.
function valuesEqual(
  type: string,
  variantValue: unknown,
  rawDefault: string,
): boolean {
  if (type !== "json") return String(variantValue) === rawDefault;
  try {
    return (
      canonicalJson(variantValue) === canonicalJson(JSON.parse(rawDefault))
    );
  } catch {
    return false;
  }
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

// Every active flag is measurable: the variant split is the test. The
// comparison always uses the flag's primary metric and a fixed 95% confidence
// level; there is no separate experiment lifecycle. Both sides live in
// ClickHouse: exposures are the denominator, conversions the numerator.
export async function computeResults(
  flag: FeatureFlagRow,
): Promise<FlagResults> {
  const [participants, conversions] = await Promise.all([
    flagExposureDAO.countByFlag(flag.projectId, flag.id),
    flagMetricDAO.countByFlag(flag.projectId, flag.id, flag.primaryMetric),
  ]);
  return buildResults(flag, participants, conversions);
}

export async function computeWinners(
  flags: FeatureFlagRow[],
): Promise<Record<string, string>> {
  if (!flags.length) return {};
  const rows = await chQuery<{
    flagId: string;
    variantKey: string;
    kind: string;
    count: string | number;
  }>(
    raw(
      `SELECT flagId, variantKey, 'participants' AS kind, countDistinct(userId) AS count
      FROM ${flagExposures.qualifiedName}
      WHERE projectId = {projectId:String} AND flagId IN {ids:Array(String)}
      GROUP BY flagId, variantKey
      UNION ALL
      SELECT flagId, variantKey, 'conversions' AS kind, countDistinct(userId) AS count
      FROM ${flagMetrics.qualifiedName}
      WHERE projectId = {projectId:String} AND (flagId, metricName) IN arrayZip({ids:Array(String)}, {metrics:Array(String)})
      GROUP BY flagId, variantKey`,
      {
        projectId: flags[0]!.projectId,
        ids: flags.map((flag) => flag.id),
        metrics: flags.map((flag) => flag.primaryMetric),
      },
    ),
  );
  return Object.fromEntries(
    flags.flatMap((flag) => {
      const counts = (kind: string) =>
        rows
          .filter((row) => row.flagId === flag.id && row.kind === kind)
          .map((row) => ({
            variantKey: row.variantKey,
            count: Number(row.count),
          }));
      const winner = buildResults(
        flag,
        counts("participants"),
        counts("conversions"),
      ).recommendation.winner;
      return winner ? [[flag.id, winner]] : [];
    }),
  );
}

function buildResults(
  flag: FeatureFlagRow,
  participants: { variantKey: string; count: number }[],
  conversions: { variantKey: string; count: number }[],
): FlagResults {
  const participantMap = new Map(
    participants.map((row) => [row.variantKey, row.count]),
  );
  const conversionMap = new Map(
    conversions.map((row) => [row.variantKey, row.count]),
  );

  // The baseline is the arm matching the flag default. When nothing
  // matches (degenerate config), the first variant keeps stats total.
  const baselineKey =
    flag.variants.find((variant) =>
      valuesEqual(flag.type, variant.value, flag.value),
    )?.key ??
    flag.variants[0]?.key ??
    "";
  const inputs = flag.variants.map((variant) => ({
    key: variant.key,
    name: variant.name,
    participants: participantMap.get(variant.key) ?? 0,
    conversions: conversionMap.get(variant.key) ?? 0,
  }));
  // Non-arm servings (audience misses, the sub-100 remainder) are recorded
  // under the system "default" key, which no variant may use. Surface them
  // as their own row so those conversions stay visible.
  if (participantMap.has("default") || conversionMap.has("default")) {
    inputs.push({
      key: "default",
      name: "Default",
      participants: participantMap.get("default") ?? 0,
      conversions: conversionMap.get("default") ?? 0,
    });
  }

  const stats: VariantStats[] = inputs.map((input) => ({
    ...input,
    conversionRate: rate(input),
    confidenceInterval: wilsonInterval(input.conversions, input.participants),
  }));
  const baseline =
    inputs.find((input) => input.key === baselineKey) ?? inputs[0];
  for (const stat of stats) {
    if (stat.key === baselineKey || !baseline) continue;
    stat.pValue = twoProportionPValue(baseline, stat);
    stat.isSignificant = stat.pValue < 0.05;
    const baselineRate = rate(baseline);
    stat.relativeImprovement =
      baselineRate === 0
        ? stat.conversionRate > 0
          ? 1
          : 0
        : (stat.conversionRate - baselineRate) / baselineRate;
  }

  return {
    featureFlagId: flag.id,
    primaryMetric: flag.primaryMetric,
    variants: stats,
    recommendation: buildRecommendation(stats, baselineKey),
  };
}

type Counts = { participants: number; conversions: number };

function rate({ participants, conversions }: Counts): number {
  return participants === 0 ? 0 : conversions / participants;
}

function normalCdf(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const p =
    0.3989423 *
    Math.exp(-(z * z) / 2) *
    t *
    (0.3193815 +
      t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - p : p;
}

function twoProportionPValue(control: Counts, treatment: Counts): number {
  if (control.participants === 0 || treatment.participants === 0) return 1;
  const pooled =
    (control.conversions + treatment.conversions) /
    (control.participants + treatment.participants);
  const se = Math.sqrt(
    pooled *
      (1 - pooled) *
      (1 / control.participants + 1 / treatment.participants),
  );
  if (se === 0) return 1;
  return 2 * (1 - normalCdf(Math.abs((rate(treatment) - rate(control)) / se)));
}

function wilsonInterval(
  conversions: number,
  participants: number,
): [number, number] {
  if (participants === 0) return [0, 0];
  const z2 = Z * Z;
  const p = conversions / participants;
  const denom = 1 + z2 / participants;
  const center = (p + z2 / (2 * participants)) / denom;
  const margin =
    (Z * Math.sqrt((p * (1 - p) + z2 / (4 * participants)) / participants)) /
    denom;
  return [Math.max(0, center - margin), Math.min(1, center + margin)];
}

function buildRecommendation(
  variants: VariantStats[],
  baselineKey: string,
): FlagResults["recommendation"] {
  const candidates = variants.filter(
    (v) =>
      v.key !== baselineKey &&
      v.key !== "default" &&
      v.isSignificant === true &&
      (v.relativeImprovement ?? 0) > 0,
  );
  if (candidates.length === 0) {
    return { confidence: "low", action: "continue" };
  }
  const winner = candidates.reduce((best, v) =>
    (v.relativeImprovement ?? 0) > (best.relativeImprovement ?? 0) ? v : best,
  );
  return {
    winner: winner.key,
    confidence: (winner.pValue ?? 1) < 0.01 ? "high" : "medium",
    action: "implement",
  };
}
