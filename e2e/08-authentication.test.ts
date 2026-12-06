/**
 * E2E Test: Authentication boundaries
 *
 * Ingestion authenticates with the app's DSN key (`sentry_key`); the admin
 * API authenticates with an OIDC Bearer token. Neither credential opens the
 * other surface.
 */

import { describe, it, expect, beforeAll } from "bun:test";
import { app, ADMIN_HEADERS, waitFor } from "./test-helpers";
import {
  mainPayload,
  type StoredEventRecord,
} from "frontend/src/lib/event-view";
const ORIGIN = "http://localhost:31337";
let projectId = "";
let appId = "";
let publicKey = "";

// This file drives the app in-process through `app.handle`: another
// deployment may own the default port.
function handle(path: string, init: RequestInit = {}): Promise<Response> {
  return app.handle(new Request(`${ORIGIN}${path}`, init));
}

function envelope(eventId: string, message: string): string {
  return [
    JSON.stringify({ sent_at: new Date().toISOString() }),
    JSON.stringify({ type: "event", content_type: "application/json" }),
    JSON.stringify({ event_id: eventId, message, level: "info" }),
    "",
  ].join("\n");
}

function sendEnvelope(body: string, key?: string): Promise<Response> {
  const query = key ? `?sentry_key=${encodeURIComponent(key)}` : "";
  return handle(`/api/${projectId}/envelope/${query}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-sentry-envelope" },
    body,
  });
}

beforeAll(async () => {
  const project = (await (
    await handle("/api/projects", {
      method: "POST",
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ name: `Auth E2E Project ${Date.now()}` }),
    })
  ).json()) as { id: string };
  const created = (await (
    await handle(`/api/projects/${project.id}/apps`, {
      method: "POST",
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ name: "Auth App", platform: "frontend" }),
    })
  ).json()) as { id: string; publicKey: string };
  projectId = project.id;
  appId = created.id;
  publicKey = created.publicKey;
});

describe("Ingestion authentication (DSN key)", () => {
  it("stores an envelope sent with the app's DSN key", async () => {
    const eventId = crypto.randomUUID();
    const response = await sendEnvelope(
      envelope(eventId, "DSN-only auth test"),
      publicKey,
    );
    expect(response.status).toBe(200);
    expect(((await response.json()) as { id: string }).id).toBe(eventId);

    const stored = await waitFor(
      () =>
        handle(`/api/apps/${appId}/events/${eventId}`, {
          headers: ADMIN_HEADERS,
        }),
      (result) => result.status === 200,
    );
    expect(
      mainPayload(((await stored.json()) as StoredEventRecord).envelopeItems)
        .message,
    ).toBe("DSN-only auth test");
  });

  it("rejects an envelope without a DSN key", async () => {
    const response = await sendEnvelope(
      envelope(crypto.randomUUID(), "no key"),
    );
    expect(response.status).toBe(401);
  });

  it("rejects an envelope with an unknown DSN key", async () => {
    const response = await sendEnvelope(
      envelope(crypto.randomUUID(), "unknown key"),
      "0".repeat(32),
    );
    expect(response.status).toBe(401);
  });

  it("rejects the admin Bearer token on an ingestion endpoint", async () => {
    const response = await handle("/api/benemetrics/flags/track", {
      method: "POST",
      headers: ADMIN_HEADERS,
      body: JSON.stringify({
        flagKey: "any",
        userId: "1",
        metric: "conversion",
        value: 1,
      }),
    });
    expect(response.status).toBe(401);
  });
});

describe("Admin authentication (OIDC Bearer)", () => {
  it("rejects an admin endpoint without a Bearer token", async () => {
    expect(
      (await handle(`/api/projects/${projectId}/feature-flags`)).status,
    ).toBe(401);
  });

  it("accepts an admin endpoint with the admin token", async () => {
    expect(
      (
        await handle(`/api/projects/${projectId}/feature-flags`, {
          headers: ADMIN_HEADERS,
        })
      ).status,
    ).toBe(200);
  });

  it("rejects an admin endpoint with only a DSN key", async () => {
    const response = await handle(
      `/api/projects/${projectId}/feature-flags?sentry_key=${encodeURIComponent(publicKey)}`,
    );
    expect(response.status).toBe(401);
  });
});
