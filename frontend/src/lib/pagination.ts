import { api } from "./api";

export async function fetchAllPages<T>(
  path: string,
  signal: AbortSignal,
  cursorOf: (row: T) => string,
  pageSize = 100,
): Promise<T[]> {
  const rows: T[] = [];
  let cursor: string | undefined;
  for (;;) {
    const query = new URLSearchParams({ limit: String(pageSize) });
    if (cursor) query.set("cursor", cursor);
    const page = await api.get<T[]>(`${path}${path.includes("?") ? "&" : "?"}${query}`, signal);
    rows.push(...page);
    if (page.length < pageSize) return rows;
    cursor = cursorOf(page[page.length - 1]!);
  }
}
