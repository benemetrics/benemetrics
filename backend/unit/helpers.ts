import { mock, spyOn } from "bun:test";
import type { JsMsg } from "@nats-io/jetstream";
import * as auth from "../auth";
import { api } from "../api";

/** Signs every request in as this user (admins are in the "admin" group). */
export function signIn(user: { id?: string; groups?: string[] } = {}) {
  spyOn(auth, "bearerUser").mockResolvedValue({
    id: user.id ?? "user",
    groups: new Set(user.groups ?? []),
  });
}

/** A request through every route and the error mapping, with no server. */
export function call(method: string, path: string, body?: unknown) {
  return api.handle(
    new Request(`http://unit${path}`, {
      method,
      ...(body !== undefined && {
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    }),
  );
}

/** A queued job's message, whose ack, nak and working are spies. */
export function message(body: unknown, deliveryCount = 1) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return {
    data: new TextEncoder().encode(text),
    headers: undefined,
    info: { deliveryCount },
    string: () => text,
    json: () => JSON.parse(text),
    ack: mock(),
    nak: mock(),
    working: mock(),
  } as unknown as JsMsg & {
    ack: ReturnType<typeof mock>;
    nak: ReturnType<typeof mock>;
    working: ReturnType<typeof mock>;
  };
}
