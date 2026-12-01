// ClickHouse's HTTP interface binds `{name:Type}` placeholders from
// `query_params`. Identifiers (table and column names) are never parameters:
// they come from the schema constants, which are trusted.
// A `Fragment` carries its own parameter object so optional clauses can be
// dropped without leaving dangling values behind. `where()` merges them and
// refuses duplicate names — silently overwriting a bound value is exactly the
// bug this layer exists to prevent.

type ParamValue = string | number | boolean | null | ParamValue[];

export type Params = Record<string, ParamValue>;

export interface Fragment {
  sql: string;
  params: Params;
}

export function raw(sql: string, params: Params = {}): Fragment {
  return { sql, params };
}

export function mergeParams(parts: readonly Params[]): Params {
  const merged: Params = {};
  for (const part of parts) {
    for (const [key, value] of Object.entries(part)) {
      if (key in merged) {
        throw new Error(
          `duplicate ClickHouse query parameter "{${key}}" — namespace it per condition`,
        );
      }
      merged[key] = value;
    }
  }
  return merged;
}

export function where(
  fragments: ReadonlyArray<Fragment | false | undefined | null>,
): Fragment {
  const kept = fragments.filter((fragment): fragment is Fragment =>
    Boolean(fragment),
  );
  if (kept.length === 0) return raw("");
  return {
    sql: `WHERE ${kept.map((fragment) => fragment.sql).join(" AND ")}`,
    params: mergeParams(kept.map((fragment) => fragment.params)),
  };
}
