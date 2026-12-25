import { spyOn } from "bun:test";
import * as auth from "../auth";
import { api } from "../api";

/** Signs every request in as this user (admins are in the "admin" group). */
export function signIn(user: { id?: string; groups?: string[] } = {}) {
  spyOn(auth, "bearerUser").mockResolvedValue({
    id: user.id ?? "user",
    groups: new Set(user.groups ?? []),
  });
}

/** A request through the UI-facing routes and the error mapping, with no server. */
export function call(
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  return api.handle(
    new Request(`http://unit${path}`, {
      method,
      headers: {
        ...(body !== undefined && { "content-type": "application/json" }),
        ...headers,
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    }),
  );
}

