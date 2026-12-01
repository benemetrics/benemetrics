/**
 * Test preload: every test file runs the real app against an in-memory
 * PGlite database (see db/index.ts) and the real NATS + ClickHouse
 * services the suite requires. Connections are
 * opened before each file and closed after it so WASM memory and sockets
 * do not accumulate across the suite.
 *
 * Registered from bunfig.toml [test].preload; runs once per test file.
 */
import { afterAll, beforeAll, beforeEach } from "bun:test";
import { readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { redis } from "bun";
// The test environment comes first: the backend reads the settings at
// import time.
import "./test-env";
// The identity provider stub configures OIDC_* at import time: the backend
// discovers the provider when it boots, so it must come before any backend
// module is loaded.
import "./oidc-provider";
import { closeDb } from "db";
import { closeClickHouse, initClickHouse } from "../clickhouse";
import { oidcProvider } from "./oidc-provider";

// Global test config: drop undeclared keys from every ArkType schema.
import { configure } from "arktype/config";
configure({ onUndeclaredKey: "delete" });

// Import the consumer only after `test-env` has acquired the cross-process
// lock and purged the streams. A static import would evaluate while
// `test-env` is suspended on the lock (Bun evaluates the sibling import),
// starting a consumer before the run owns the shared NATS streams.
const { stopConsumers } = await import("../backend/consumer");

// WebView profile cleanup and test lifecycle hooks below; NATS stream
// purges and test consumer setup live in ./test-env.ts so they run before
// any backend module (which starts consuming on import) loads.

// Bun's WebView leaves its Chrome profile in the temp directory; a suite
// leaves hundreds behind, and a full temp filesystem makes Chrome abort on
// start. The profiles are per-run scratch space, so they are cleared
// before the next file opens its WebView.
function clearWebViewProfiles(): void {
  try {
    for (const entry of readdirSync(tmpdir())) {
      if (!entry.includes(".bun-chrome")) continue;
      rmSync(join(tmpdir(), entry), { recursive: true, force: true });
    }
  } catch {
    // The cleanup is best-effort.
  }
}

beforeAll(async () => {
  clearWebViewProfiles();
  // Re-assert OIDC env vars for every test file: earlier test files may
  // have deleted them (e.g. 19-admin-guard.test.ts). The provider stub
  // is cached on globalThis and stays running across files.
  if (oidcProvider) {
    process.env.OIDC_ISSUER = oidcProvider.issuer;
    process.env.OIDC_CLIENT_ID = oidcProvider.clientId;
    process.env.OIDC_AUDIENCE = oidcProvider.clientId;
    process.env.OIDC_ALLOW_INSECURE_HTTP = "true";
  }
  await initClickHouse();
  // A file that crashed may have skipped its afterAll: purge any
  // leftover backlog so this file starts clean. (Purge only — the file's
  // own consumer loops are already attached to the test durables.)
  await purgeNatsStreams();
});

beforeEach(async () => {
  // The preload runs once per process: a scope cached by an earlier test
  // would hide grants/groups created later.
  await redis.incr("PERMISSIONS_GENERATION");
});

async function natsManager() {
  const { connect } = await import("@nats-io/transport-node");
  const { jetstreamManager } = await import("@nats-io/jetstream");
  const nats = await connect({
    servers: process.env.NATS_SERVERS,
    user: process.env.CLICKHOUSE_NATS_USER ?? "sentries-internal",
    pass: process.env.CLICKHOUSE_NATS_PASSWORD ?? "sentries-dev-internal-pass",
  });
  return { nats, manager: await jetstreamManager(nats) };
}

async function purgeNatsStreams(): Promise<void> {
  const { nats, manager } = await natsManager();
  try {
    await manager.streams.purge("CONSUMERS");
    await manager.streams.purge("QUEUE");
    await manager.streams.purge("DLQ");
  } finally {
    await nats.close();
  }
}

afterAll(async () => {
  // Detach this file's consumer loops before the database closes: the preload
  // re-runs per file, so a leftover loop would keep pulling messages meant
  // for the next file (and write them into a closed database).
  await stopConsumers();
  await closeClickHouse();
  await closeDb();
  // Purge leftover backlog so the next file starts clean. (Purge only:
  // the single shared consumer set must keep its durables.)
  await purgeNatsStreams();
});
