import { formatDistanceToNow } from "date-fns";

export function timeAgoReal(iso: string | null | undefined): string {
  if (!iso) return "never";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "never";
  return formatDistanceToNow(date, { addSuffix: true });
}

export function hoursSinceReal(iso: string | null | undefined): number {
  if (!iso) return Number.POSITIVE_INFINITY;
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return Number.POSITIVE_INFINITY;
  return (Date.now() - time) / 3_600_000;
}

// The 24 hourly counts ending with the current hour, 0 for an hour with none.
export function lastDayByHour(buckets: Array<{ bucketStart: string; count: number }>): number[] {
  const hour = 3_600_000;
  const currentHour = Math.floor(Date.now() / hour) * hour;
  const counts = new Map(buckets.map((bucket) => [Date.parse(bucket.bucketStart), bucket.count]));
  return Array.from({ length: 24 }, (_, i) => counts.get(currentHour - (23 - i) * hour) ?? 0);
}
