import { raw, type Fragment } from "./params";

export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 100;

export function chLimit(requested?: number): number {
  return Math.min(Math.max(requested ?? DEFAULT_LIMIT, 1), MAX_LIMIT);
}

/**
 * `(ts < anchor OR (ts = anchor AND id < anchorId))` for `ORDER BY ts DESC, id DESC`.
 *
 * The timestamp binds as a String and is parsed by ClickHouse, matching the
 * rest of the store: ISO `T`/`Z` values are not accepted as DateTime64
 * parameters, and a malformed cursor yields no rows rather than an error.
 */
export function descKeyset(
  timestampColumn: string,
  idColumn: string,
  anchor: { timestamp: string; id: string },
): Fragment {
  return raw(
    `(${timestampColumn} < parseDateTime64BestEffort({keysetAt:String}, 3)
      OR (${timestampColumn} = parseDateTime64BestEffort({keysetAt:String}, 3)
          AND ${idColumn} < {keysetId:String}))`,
    { keysetAt: anchor.timestamp, keysetId: anchor.id },
  );
}
