/**
 * Shared helpers for in-process API tests.
 *
 * Requests go straight through `app.handle(new Request(...))`: no listener,
 * no port, no teardown. Suites that need a real HTTP listener or a browser
 * — SDK-driven tests, WebView UI tests — keep using `e2e/test-helpers.ts`.
 * (The live-feed hop drives a real WebSocket client from here; it needs no
 * listener, only the NATS broker.)
 *
 * Authentication is OIDC. `e2e/preload.ts` boots the identity provider stub
 * and sets `OIDC_ISSUER` / `OIDC_CLIENT_ID` before any backend module loads,
 * so `backend/auth.ts` verifies Bearer JWTs. The helpers seed an `admin`
 * permission rule and sign an admin JWT carrying the `admin` group; that JWT
 * authenticates as an administrator through `resolveIdentity`.
 *
 * There is no `ADMIN_TOKEN` anymore: `ADMIN_HEADERS` carries a `Bearer`
 * OIDC admin token, and `ADMIN_JWT` is the raw token.
 */

import { db } from "db";
import { eventsDAO } from "clickhouse";
import { chQuery } from "clickhouse/client";
import { raw } from "clickhouse/params";
import { metrics } from "clickhouse/schema/metrics";
import type { StoredEvent } from "../protocol/events";
import { connect, type NatsConnection } from "@nats-io/transport-node";
import { jetstreamManager } from "@nats-io/jetstream";
import { issueDigest } from "../domain/issue-digest";
import type { IssueFilter } from "../domain/issue-types";
import { oidcProvider } from "e2e/oidc-provider";
import {
  mainPayload,
  type StoredEventRecord,
} from "frontend/src/lib/event-view";
import { permissionRules } from "db/schema/permissions";

/** Canonical origin for in-process requests; DSN hosts derive from it. */
export const TEST_ORIGIN = "http://test.local";

// Sign an admin JWT carrying the `admin` group. The provider stub is already
// started by `e2e/preload.ts`, which also set OIDC_* before `backend/auth.ts`
// loaded, so the backend can verify this token.
export const ADMIN_JWT = await oidcProvider.sign({
  claims: { sub: "backend-admin", groups: ["admin"] },
});

// Seed the `admin` group into permission_rules so the allowed-groups gate in
// `resolveIdentity` admits the admin JWT. The database is fresh per test file
// (in-memory PGlite), so this runs once per file at helper import time.
await db
  .insert(permissionRules)
  .values({
    name: "admin",
    group: "admin",
    isEnabled: true,
    canWrite: true,
  })
  .onConflictDoNothing();

const { default: app } = await import("../index");

export { app };

export const ADMIN_HEADERS = {
  "Content-Type": "application/json",
  Authorization: `Bearer ${ADMIN_JWT}`,
} as const;

/** fetch-shaped, but routed through `app.handle` (no network). */
export function handleFetch(
  input: string | URL | Request,
  init?: RequestInit,
): Promise<Response> {
  if (input instanceof Request) return app.handle(input);

  // No network hop means no automatic Host header; set it so request-derived
  // values (e.g. app DSN hosts) stay consistent with the URL the test used.
  const url = new URL(String(input), TEST_ORIGIN);
  const headers = new Headers(init?.headers);
  if (!headers.has("host")) headers.set("host", url.host);
  return app.handle(new Request(url, { ...init, headers }));
}

export interface TestApp {
  baseUrl: string;
  dsn: string;
  projectId: string;
  appId: string;
  /** Alias for `appId`, kept for suites that call it `id`. */
  id: string;
  publicKey: string;
}

/** Provisions a project + app through the admin API (no server started). */
export async function startTestApp(platform = "frontend"): Promise<TestApp> {
  const projectResponse = await handleFetch(`${TEST_ORIGIN}/api/projects`, {
    method: "POST",
    headers: ADMIN_HEADERS,
    body: JSON.stringify({
      name: `E2E Project ${crypto.randomUUID().slice(0, 8)}`,
    }),
  });
  if (!projectResponse.ok) {
    throw new Error(
      `Failed to create test project: ${projectResponse.status} ${await projectResponse.text()}`,
    );
  }
  const project = (await projectResponse.json()) as { id: string };

  const appResponse = await handleFetch(
    `${TEST_ORIGIN}/api/projects/${project.id}/apps`,
    {
      method: "POST",
      headers: ADMIN_HEADERS,
      body: JSON.stringify({ name: "E2E App", platform }),
    },
  );
  if (!appResponse.ok) {
    throw new Error(`Failed to create test app: ${appResponse.status}`);
  }
  const created = (await appResponse.json()) as {
    id: string;
    publicKey: string;
  };

  return {
    baseUrl: TEST_ORIGIN,
    dsn: `http://${created.publicKey}@${new URL(TEST_ORIGIN).host}/1`,
    projectId: project.id,
    appId: created.id,
    id: created.id,
    publicKey: created.publicKey,
  };
}

/** Polls `fn` until `predicate` passes; returns the last observed value. */
export async function waitFor<T>(
  fn: () => Promise<T>,
  predicate: (value: T) => boolean,
  timeoutMs = 25000,
): Promise<T> {
  const start = Date.now();
  let last!: T;
  while (Date.now() - start < timeoutMs) {
    last = await fn();
    if (predicate(last)) return last;
    await Bun.sleep(100);
  }
  return await fn();
}

export function extractEventItems(
  envelopeItems: string,
): Array<Record<string, unknown>> {
  try {
    const items = JSON.parse(envelopeItems);
    if (!Array.isArray(items)) return [];
    return items
      .filter(
        (item) =>
          item?.header?.type === "event" &&
          item?.payload &&
          typeof item.payload === "object",
      )
      .map((item) => item.payload as Record<string, unknown>);
  } catch {
    return [];
  }
}

/** Builds a publisher for the per-app events subject. */
export function makeEventPublisher(
  getJetstream: () => {
    publish(subject: string, data: Uint8Array): Promise<{ seq: number }>;
  },
) {
  return (
    message: Record<string, unknown>,
    projectId: string,
    appId: string,
  ) => {
    const issueEvents =
      message.issueEvents ??
      (typeof message.envelopeItems === "string"
        ? JSON.stringify(
            extractEventItems(message.envelopeItems).map(issueDigest),
          )
        : undefined);
    return getJetstream().publish(
      `${TEST_EVENTS_SUBJECT}.${projectId}.${appId}`,
      new TextEncoder().encode(JSON.stringify({ ...message, issueEvents })),
    );
  };
}

/** Builds a webhook waiter over a captured-call array. */
export function makeWebhookWaiter(
  getCalls: () => Array<{ body: Record<string, unknown> }>,
) {
  return (predicate: (body: Record<string, unknown>) => boolean) =>
    waitFor(
      () => Promise.resolve(getCalls().map((call) => call.body)),
      (bodies) => bodies.some(predicate),
    );
}

/**
 * Polls ClickHouse until the stored event is visible. Ingestion is a
 * publish: the engine consumer inserts asynchronously.
 */
export async function waitForStoredEvent(
  eventId: string,
  timeoutMs = 10000,
): Promise<StoredEvent> {
  const stored = await waitFor(
    () => eventsDAO.findById(eventId),
    (value) => value !== undefined,
    timeoutMs,
  );
  if (!stored) throw new Error(`Event ${eventId} did not land in ClickHouse`);
  return stored;
}

/** The metric samples stored for one event, by metric name. */
export function metricSamplesForEvent(eventId: string) {
  return chQuery<{
    projectId: string;
    appId: string;
    metric: string;
    value: number;
    dimension: string;
  }>(
    raw(
      `SELECT projectId, appId, metric, value, dimension
         FROM ${metrics.qualifiedName} FINAL
        WHERE eventId = {eventId:String}
        ORDER BY metric ASC`,
      { eventId },
    ),
  );
}

/** Polls an admin GET until it succeeds (event reads lag behind ingestion). */
export async function waitForApiGet<T>(
  path: string,
  timeoutMs = 10000,
): Promise<T> {
  const response = await waitFor(
    () => handleFetch(`${TEST_ORIGIN}${path}`, { headers: ADMIN_HEADERS }),
    (result) => result.status === 200,
    timeoutMs,
  );
  if (!response.ok) {
    throw new Error(`GET ${path} did not succeed: ${response.status}`);
  }
  return (await response.json()) as T;
}

export const waitForEventPayload = async (appId: string, eventId: string) =>
  mainPayload(
    (
      await waitForApiGet<StoredEventRecord>(
        `/api/apps/${appId}/events/${eventId}`,
      )
    ).envelopeItems,
  ) as Record<string, any>;

/** The JetStream stream/consumers the suite relies on (backend/nats.ts). */
export const TEST_STREAM = "CONSUMERS";
export const TEST_EVENTS_SUBJECT = "benemetrics.events";
export const TEST_METRICS_SUBJECT = "benemetrics.metrics";

/** Connects to the broker the backend uses (the suite requires NATS). */
export async function connectTestNats(): Promise<NatsConnection> {
  // The suite authenticates with the backend's config user — the callout
  // authorizes every other connection.
  return connect({
    servers: process.env.NATS_SERVERS || "nats://localhost:4222",
    user: process.env.NATS_AUTH_USER || "sentries-auth",
    pass: process.env.NATS_AUTH_PASSWORD || "sentries-dev-auth-pass",
  });
}

/**
 * Waits until a durable consumer has acknowledged up to `streamSeq` and
 * has nothing pending — i.e. the hop that consumes the message is done.
 * A pull consumer may not have pulled yet, so the ack floor is checked
 * together with the pending count.
 */
export async function waitForConsumerAck(
  consumer: string,
  streamSeq: number,
  timeoutMs = 10000,
): Promise<void> {
  const nats = await connectTestNats();
  try {
    const manager = await jetstreamManager(nats);
    await waitFor(
      async () => {
        const info = await manager.consumers.info(TEST_STREAM, consumer);
        return (
          info.ack_floor.stream_seq >= streamSeq &&
          (info.num_ack_pending ?? 0) === 0
        );
      },
      (done) => done,
      timeoutMs,
    );
  } finally {
    await nats.close();
  }
}

// --- Shared request/utility helpers -----------------------------------------
// Previously copy-pasted into most test files. One copy keeps auth and
// base-URL behavior consistent and makes each suite shorter.

/** Unique-ish token for names/keys within a test run. */
export const uniq = () =>
  Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);

/** Parse a response body as JSON. */
export async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

/**
 * Builds an in-process request helper bound to a base URL. The returned
 * function keeps the `(method, path, body?, tokenOrHeaders?)` shape the test
 * suites already use.
 */
export function makeApiRequest(
  getBaseUrl: () => string,
  defaultHeaders: Record<string, string> = ADMIN_HEADERS,
) {
  return async function request(
    method: string,
    path: string,
    body?: unknown,
    tokenOrHeaders?: string | Record<string, string>,
  ): Promise<Response> {
    const headers: Record<string, string> =
      tokenOrHeaders === undefined
        ? defaultHeaders
        : typeof tokenOrHeaders === "string"
          ? { ...defaultHeaders, Authorization: tokenOrHeaders }
          : tokenOrHeaders;
    const init: RequestInit = { method, headers };
    if (body !== undefined) init.body = JSON.stringify(body);
    return handleFetch(`${getBaseUrl()}${path}`, init);
  };
}

/** An app-scoped issue list URL with the structured filter. */
export function issueUrl(
  appId: string,
  filter: IssueFilter = {},
  params: Record<string, string> = {},
): string {
  const search = new URLSearchParams(params);
  for (const [key, value] of Object.entries(filter)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const entry of value) search.append(key, String(entry));
    } else {
      search.set(key, String(value));
    }
  }
  return `/api/apps/${appId}/issues?${search.toString()}`;
}

/** An app-scoped issue counts URL. */
export function issueCountsUrl(appId: string): string {
  return `/api/apps/${appId}/issues/counts`;
}
