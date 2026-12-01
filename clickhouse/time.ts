// ClickHouse writes and reads UTC. The HTTP client returns `YYYY-MM-DD
// HH:MM:SS.sss`; the API exposes ISO-8601.

export function toIsoTimestamp(value: string): string {
  const parsed = new Date(
    value.includes("T") ? value : `${value.replace(" ", "T")}Z`,
  );
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
}
