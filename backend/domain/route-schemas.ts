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

/**
 * A DSN public key as the backend emits it: 32 dashless hex characters.
 * Sentry DSN keys are dashless; anything else can never match a stored key,
 * so the boundary rejects it before it reaches the uuid column (where it
 * would throw 22P02 instead of failing closed with a 401).
 */
export const sentryKey = arktype("string").matching(/^[0-9a-fA-F]{32}$/);
