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
