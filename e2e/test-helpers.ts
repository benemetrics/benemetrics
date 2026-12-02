/**
 * Shared helpers for listener-needing e2e suites (SDK-driven tests, WebView
 * UI tests); in-process API tests live in `backend/tests/` and use
 * `backend/tests/test-helpers.ts` instead.
 *
 * Starts the real backend on an ephemeral port and provisions a project +
 * app through the admin API. Ingestion never auto-creates apps anymore, so
 * SDK-based tests need a real DSN.
 *
 * Authentication is OIDC. `e2e/preload.ts` boots the identity provider stub
 * and sets `OIDC_ISSUER` / `OIDC_CLIENT_ID` before any backend module loads,
 * so `backend/auth.ts` verifies Bearer JWTs. The helpers seed an `admin`
 * permission rule and sign an admin JWT carrying the `admin` group; that JWT
 * authenticates as an administrator through `resolveIdentity`.
 *
 * There is no `ADMIN_TOKEN` anymore: `ADMIN_HEADERS` carries a `Bearer`
 * OIDC admin token, and `ADMIN_JWT` is the raw token for surfaces that store
 * the credential in the browser (sessionStorage).
 */

import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { connect, type NatsConnection } from "@nats-io/transport-node";
import { db } from "db";
import { permissionRules } from "db/schema/permissions";
import { oidcProvider } from "./oidc-provider";
import {
  mainPayload,
  type StoredEventRecord,
} from "frontend/src/lib/event-view";
import { parseStoredEvent } from "./stored-events";
// Static on purpose: a top-level dynamic import of the backend breaks Bun's
// global S3 client for later files in the same run.
import app from "../backend";

// The identity provider stub is already started by `e2e/preload.ts` (it sets
// OIDC_* before the backend imports `backend/auth.ts`). Sign an admin JWT
// carrying the `admin` group.
const adminJwt = await oidcProvider.sign({
  claims: { sub: "e2e-admin", groups: ["admin"] },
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

export { app };

export const ADMIN_JWT = adminJwt;

export const ADMIN_HEADERS = {
  "Content-Type": "application/json",
  Authorization: `Bearer ${adminJwt}`,
};

/**
 * Stores the credential before the SPA boots. Loading a static asset of the
 * app's origin primes sessionStorage without starting the SPA (which would
 * otherwise enter the provider login flow while the page has no credential).
 */
export async function primeSession(
  view: Bun.WebView,
  baseUrl: string,
  token: string,
): Promise<void> {
  // Load a static asset of the app's origin: it does not boot the SPA (so
  // no provider redirect), but sessionStorage is writable for the origin.
  const html = await (await fetch(`${baseUrl}`)).text();
  const asset = html.match(/(?:href|src)="(\/_bun\/[^"]+)"/)?.[1];
  await view.navigate(`${baseUrl}${asset ?? "/_bun/"}`);
  await view.evaluate(
    `sessionStorage.setItem("benemetrics.credential", ${JSON.stringify(token)})`,
  );
}

/** Polls `fn` until the predicate holds; throws with the last value on timeout. */
export async function waitFor<T>(
  fn: () => Promise<T>,
  predicate: (value: T) => boolean,
  timeoutMs = 10000,
): Promise<T> {
  const start = Date.now();
  let last!: T;
  while (Date.now() - start < timeoutMs) {
    last = await fn();
    if (predicate(last)) return last;
    await Bun.sleep(100);
  }
  throw new Error(
    `waitFor timed out after ${timeoutMs}ms; last value: ${JSON.stringify(last)?.slice(0, 500)}`,
  );
}

type ParsedStoredEvent = ReturnType<typeof parseStoredEvent>;

/** Polls an app's events list until an item matches; throws on timeout. */
export async function waitForEventListItem(
  baseUrl: string,
  predicate: (item: ParsedStoredEvent) => boolean,
  timeoutMs: number,
  appId: string,
): Promise<ParsedStoredEvent> {
  const item = await waitFor(
    async () => {
      const response = await fetch(
        `${baseUrl}/api/apps/${appId}/events?limit=100`,
        {
          headers: ADMIN_HEADERS,
        },
      );
      const body = (await response.json()) as { data?: StoredEventRecord[] };
      return (body.data ?? []).map(parseStoredEvent).find(predicate) ?? null;
    },
    (value) => value !== null,
    timeoutMs,
  );
  return item!;
}

/** Connects to the broker the backend uses, as the backend's config user. */
export function connectNats(): Promise<NatsConnection> {
  return connect({
    servers: process.env.NATS_SERVERS || "nats://localhost:4222",
    user: process.env.NATS_AUTH_USER || "sentries-auth",
    pass: process.env.NATS_AUTH_PASSWORD || "sentries-dev-auth-pass",
  });
}

export interface TestServer {
  baseUrl: string;
  dsn: string;
  projectId: string;
  appId: string;
  publicKey: string;
  stop: () => void;
}

export async function startTestServer(
  platform = "frontend",
): Promise<TestServer> {
  app.listen(0);
  const server = (app as any).server;
  const baseUrl = `http://localhost:${server.port}`;

  const projectResponse = await fetch(`${baseUrl}/api/projects`, {
    method: "POST",
    headers: ADMIN_HEADERS,
    body: JSON.stringify({
      name: `E2E Project ${crypto.randomUUID().slice(0, 8)}`,
    }),
  });
  if (!projectResponse.ok) {
    throw new Error(`Failed to create test project: ${projectResponse.status}`);
  }
  const project = (await projectResponse.json()) as { id: string };

  const appResponse = await fetch(
    `${baseUrl}/api/projects/${project.id}/apps`,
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
    baseUrl,
    dsn: `http://${created.publicKey}@${new URL(baseUrl).host}/1`,
    projectId: project.id,
    appId: created.id,
    publicKey: created.publicKey,
    stop: () => server?.stop(true),
  };
}

// --- Shared request/utility helpers -----------------------------------------
// Previously copy-pasted into most e2e files. One copy keeps base-URL/auth
// behavior consistent and makes each suite shorter.

/** Unique-ish token for names/keys within a test run. */
export const uniq = () =>
  Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);

/** Parse a response body as JSON. */
export async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

/**
 * Builds a listener-based request helper bound to a base URL. The returned
 * function keeps the `(method, path, body?, tokenOrHeaders?)` shape the e2e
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
    return fetch(`${getBaseUrl()}${path}`, init);
  };
}

/** Initializes the Sentry SDK once for an e2e process. */
export function initSentryForTest(config: {
  dsn: string;
  release?: string;
}): void {
  const { init } = require("@sentry/bun");
  init({
    dsn: config.dsn,
    release: config.release || "test-release",
    environment: "test",
    defaultIntegrations: false,
    // Tracing must be on from the first init: OpenTelemetry's global tracer
    // is registered once per process, and a non-recording provider from an
    // earlier file would suppress the later files' transactions.
    tracesSampleRate: 1.0,
  });
}

/** Shape returned by the event read endpoints in the e2e API tests. */
export interface TestResult {
  id?: string;
  [key: string]: unknown;
}

/** Builds `waitForEvent` bound to a listener + app id; throws on timeout. */
export function makeEventWaiters<T = Record<string, unknown>>(
  getBaseUrl: () => string,
  getAppId: () => string,
  defaultTimeoutMs = 25000,
) {
  async function waitForEvent(
    eventId: string,
    timeoutMs = defaultTimeoutMs,
  ): Promise<T> {
    const event = await waitFor(
      async () => {
        const response = await fetch(
          `${getBaseUrl()}/api/apps/${getAppId()}/events/${eventId}`,
          { headers: ADMIN_HEADERS },
        );
        return response.ok
          ? (mainPayload(
              ((await response.json()) as StoredEventRecord).envelopeItems,
            ) as T)
          : null;
      },
      (value) => value !== null,
      timeoutMs,
    );
    return event!;
  }

  return { waitForEvent };
}

/**
 * Runs the pinned sentry-cli against `baseUrl` with an upload token, as a
 * build would. The output is returned so a failure shows the CLI's own error.
 */
export async function runSentryCli(
  baseUrl: string,
  token: string,
  args: string[],
): Promise<{ exitCode: number; output: string }> {
  const proc = Bun.spawn(
    ["node_modules/.bin/sentry-cli", "--log-level=debug", ...args],
    {
      env: {
        ...process.env,
        SENTRY_URL: baseUrl,
        SENTRY_AUTH_TOKEN: token,
        SENTRY_ORG: "o",
        SENTRY_PROJECT: "p",
        SENTRY_DISABLE_UPDATE_CHECK: "true",
        SENTRY_LOAD_DOTENV: "0",
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, output: `${stdout}\n${stderr}` };
}

/** Uploads `files` (paths relative to the upload root) with `sourcemaps upload`. */
export async function uploadWithSentryCli(options: {
  baseUrl: string;
  token: string;
  release: string;
  urlPrefix: string;
  files: Record<string, string>;
}): Promise<{ exitCode: number; output: string }> {
  const root = await mkdtemp(join(tmpdir(), "sentry-cli-e2e-"));
  try {
    for (const [path, content] of Object.entries(options.files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), content);
    }
    return await runSentryCli(options.baseUrl, options.token, [
      "sourcemaps",
      "upload",
      "--release",
      options.release,
      "--url-prefix",
      options.urlPrefix,
      root,
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/**
 * Ingests an error with one stack frame for `release` and returns that frame
 * as the server stored it, once the event can be read back.
 */
export async function ingestFrame(
  server: TestServer,
  release: string | undefined,
  frame: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const eventId = crypto.randomUUID().replace(/-/g, "");
  const response = await fetch(
    `${server.baseUrl}/api/1/store/?sentry_key=${encodeURIComponent(server.publicKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        event_id: eventId,
        level: "error",
        release,
        exception: {
          values: [
            { type: "Error", value: "boom", stacktrace: { frames: [frame] } },
          ],
        },
        ...extra,
      }),
    },
  );
  if (!response.ok) throw new Error(`ingest failed: ${response.status}`);
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const stored = await fetch(
      `${server.baseUrl}/api/apps/${server.appId}/events/${eventId}`,
      { headers: ADMIN_HEADERS },
    );
    if (stored.ok) {
      const event = mainPayload(
        ((await stored.json()) as StoredEventRecord).envelopeItems,
      ) as {
        exception: {
          values: Array<{
            stacktrace: { frames: Array<Record<string, unknown>> };
          }>;
        };
      };
      return event.exception.values[0]!.stacktrace.frames[0]!;
    }
    await Bun.sleep(100);
  }
  throw new Error("ingested event never showed up");
}
