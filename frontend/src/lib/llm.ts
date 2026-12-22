export const llmWindows = { "1h": 3_600_000, "24h": 86_400_000, "7d": 604_800_000, "30d": 2_592_000_000 } as const;

export const formatCost = (usd: number | null) =>
  usd === null ? "—" : `$${usd.toFixed(usd < 0.01 ? 4 : 2)}`;

export const formatMs = (ms: number) =>
  ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;

interface Span {
  spanId: string;
  parentSpanId: string;
  startedAt: string;
}

export function callTree<T extends Span>(rows: T[]) {
  const ids = new Set(rows.map((row) => row.spanId));
  const byStart = (a: T, b: T) => a.startedAt.localeCompare(b.startedAt);
  const children = (parent: string) =>
    rows.filter((row) => row.parentSpanId === parent).sort(byStart);
  const seen = new Set<string>();
  const walk = (row: T, depth: number): { row: T; depth: number }[] => {
    seen.add(row.spanId);
    return [
      { row, depth },
      ...children(row.spanId)
        .filter((child) => !seen.has(child.spanId))
        .flatMap((child) => walk(child, depth + 1)),
    ];
  };
  const roots = rows
    .filter((row) => !ids.has(row.parentSpanId))
    .sort(byStart)
    .flatMap((root) => walk(root, 0));
  const looped = rows
    .filter((row) => !seen.has(row.spanId))
    .sort(byStart)
    .flatMap((row) => (seen.has(row.spanId) ? [] : walk(row, 0)));
  return [...roots, ...looped];
}

export function exporterEnv(
  protocol: "http/json" | "http/protobuf" | "grpc",
  origin: string,
  key: string,
) {
  const url = new URL(origin);
  return [
    `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=${
      protocol === "grpc"
        ? `${url.protocol}//${url.hostname}:4317`
        : `${origin}/api/1/otlp/v1/traces`
    }`,
    `OTEL_EXPORTER_OTLP_TRACES_PROTOCOL=${protocol}`,
    `OTEL_EXPORTER_OTLP_HEADERS=x-glitchlog-key=${key}`,
    ...(protocol === "grpc" && url.protocol === "http:"
      ? ["OTEL_EXPORTER_OTLP_TRACES_INSECURE=true"]
      : []),
  ].join("\n");
}

const textOf = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map(textOf).join("\n")
      : content && typeof content === "object" && "type" in content && content.type === "text"
        ? textOf("content" in content ? content.content : "text" in content ? content.text : "")
        : JSON.stringify(content);

export function parseMessages(value: string) {
  try {
    const messages: unknown = JSON.parse(value);
    if (!Array.isArray(messages) || messages.length === 0) return null;
    return messages.map((message) => {
      if (!message || typeof message.role !== "string") throw new Error("not a message");
      return { role: message.role, text: textOf(message.parts ?? message.content) };
    });
  } catch {
    return null;
  }
}

export const scoreText = (score: { name: string; value: number | null; label: string }) =>
  `${score.name}: ${score.label || Number(score.value?.toFixed(2))}`;

export const scoreCurl = (origin: string, key: string) =>
  `curl -X POST ${origin}/api/1/llm/scores \\
  -H 'x-glitchlog-key: ${key}' \\
  -H 'content-type: application/json' \\
  -d '{"traceId":"<trace id>","spanId":"<span id>","name":"thumb","value":true}'`;

interface Arm {
  arm: string;
  calls: number;
  traces: number;
  errors: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  p95: number;
  scores: { name: string; mean: number | null; count: number }[];
}

export function compareArms(arms: Arm[], baseline: string) {
  const rows = arms.map((arm) => ({
    arm: arm.arm,
    calls: arm.calls,
    traces: arm.traces,
    errorRate: arm.errors / arm.calls,
    costPerTrace: arm.costUsd === null ? null : arm.costUsd / arm.traces,
    tokensPerTrace: (arm.inputTokens + arm.outputTokens) / arm.traces,
    p95: arm.p95,
    scores: Object.fromEntries(arm.scores.map(({ name, mean, count }) => [name, { mean, count }])),
  }));
  const base = rows.find((row) => row.arm === baseline);
  const change = (value: number | null, from: number | null | undefined) =>
    value === null || !from ? null : (value - from) / from;
  return rows.map((row) => ({
    ...row,
    delta:
      !base || row === base
        ? null
        : {
            errorRate: change(row.errorRate, base.errorRate),
            costPerTrace: change(row.costPerTrace, base.costPerTrace),
            p95: change(row.p95, base.p95),
          },
  }));
}

export const costBuckets = (
  rows: { key: string; costUsd: number | null; calls: number }[],
  fromMs: number,
  nowMs: number,
  step: "hour" | "day",
) => {
  const size = step === "hour" ? 3_600_000 : 86_400_000;
  const keyOf = (ms: number) =>
    step === "hour" ? `${new Date(ms).toISOString().slice(0, 13)}:00:00Z` : new Date(ms).toISOString().slice(0, 10);
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const buckets = [];
  for (let at = Math.floor(fromMs / size) * size; at <= nowMs; at += size) {
    const key = keyOf(at);
    buckets.push({ key, costUsd: byKey.get(key)?.costUsd ?? 0, calls: byKey.get(key)?.calls ?? 0 });
  }
  return buckets;
};
