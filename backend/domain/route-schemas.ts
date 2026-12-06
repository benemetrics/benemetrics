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

export const idParams = arktype({ id: "string.uuid" });

// A user-given name (project, app, channel, rule): trimmed, 1–200 characters.
export const displayName = arktype("string.trim").to("0 < string <= 200");

export const projectDescription = arktype("string <= 1000");
