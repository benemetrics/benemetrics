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
  const walk = (row: T, depth: number): { row: T; depth: number }[] => [
    { row, depth },
    ...children(row.spanId).flatMap((child) => walk(child, depth + 1)),
  ];
  return rows
    .filter((row) => !ids.has(row.parentSpanId))
    .sort(byStart)
    .flatMap((root) => walk(root, 0));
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
