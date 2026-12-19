import { type as arktype } from "arktype";
import { status } from "elysia";

export async function assertFound<T>(
  value: Promise<T | undefined | null> | T | undefined | null,
): Promise<T> {
  const found = await value;
  if (found === undefined || found === null) throw status(404, "");
  return found;
}

export const cursorQuery = arktype({
  cursor: "string?",
  limit: "string.integer.parse?",
});

export const idCursorQuery = arktype({
  cursor: "string.uuid?",
  limit: "string.integer.parse?",
});

export const stringArray = arktype("string | string[]").pipe((value) =>
  Array.isArray(value) ? value : [value],
);

// Elysia 2's Standard Schema query parser keeps only one value per key.
// Restore repeated parameters before ArkType validates the array schemas.
export function collectRepeatedQuery({
  query,
  request,
}: {
  query: Record<string, unknown>;
  request: Request;
}): void {
  const grouped = new Map<string, string[]>();
  for (const [key, value] of new URL(request.url).searchParams) {
    if (!Object.hasOwn(query, key)) continue;
    const values = grouped.get(key);
    if (values) values.push(value);
    else grouped.set(key, [value]);
  }
  for (const [key, values] of grouped) if (values.length > 1) query[key] = values;
}

export const idParams = arktype({ id: "string.uuid" });

// A user-given name (project, app, channel, rule): trimmed, 1–200 characters.
export const displayName = arktype("string.trim").to("0 < string <= 200");

export const projectDescription = arktype("string <= 1000");
