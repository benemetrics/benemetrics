/**
 * Cross-process lock for the integration test suite.
 *
 * Every test process talks to the same NATS JetStream streams and durable
 * consumers (`test-benemetrics-backend-consumer-*`, `clickhouse-*`). A
 * workqueue/interest stream deletes a message once any consumer acks it, so
 * two concurrent test runs split each other's messages and intermittently
 * time out (the alerting and NATS->Postgres hops are the sensitive ones).
 *
 * The lock makes concurrent runs serialize: the second process waits until
 * the first exits. It is acquired by the preload before any stream purge or
 * consumer is created. A stale lock (dead PID, or older than 30 minutes) is
 * reclaimed so a crashed run cannot wedge the suite.
 */

import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const LOCK_PATH = join(tmpdir(), "sentry-backend-tests.lock");
const STALE_MS = 30 * 60 * 1000;

const state = globalThis as { __sentryTestLockHeld?: boolean };

interface Owner {
  pid: number;
  at: number;
}

function readOwner(): Owner | null {
  try {
    const [pidLine, atLine] = readFileSync(LOCK_PATH, "utf8").split("\n");
    const pid = Number(pidLine);
    const at = Number(atLine);
    if (!Number.isInteger(pid) || pid <= 0) return null;
    return { pid, at: Number.isFinite(at) ? at : 0 };
  } catch {
    return null;
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to another user.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function release(): void {
  if (!state.__sentryTestLockHeld) return;
  state.__sentryTestLockHeld = false;
  try {
    unlinkSync(LOCK_PATH);
  } catch {
    // Already gone.
  }
}

export async function acquireTestLock(): Promise<void> {
  if (state.__sentryTestLockHeld) return;

  const started = Date.now();
  for (;;) {
    try {
      writeFileSync(LOCK_PATH, `${process.pid}\n${Date.now()}`, { flag: "wx" });
      state.__sentryTestLockHeld = true;
      process.once("exit", release);
      process.once("SIGINT", () => {
        release();
        process.exit(130);
      });
      process.once("SIGTERM", () => {
        release();
        process.exit(143);
      });
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }

    const owner = readOwner();
    const stale =
      !owner ||
      owner.pid === process.pid ||
      !isAlive(owner.pid) ||
      (owner.at > 0 && Date.now() - owner.at > STALE_MS);

    if (stale) {
      // Re-read before deleting so we do not remove a lock a racing process
      // just acquired.
      const current = readOwner();
      if (!current || current.pid === owner?.pid) {
        try {
          unlinkSync(LOCK_PATH);
        } catch {
          // Someone else cleaned it up.
        }
      }
      continue;
    }

    if (Date.now() - started > 60_000) {
      console.warn(
        `[test-lock] waiting for test run PID ${owner.pid} to finish (${Math.round((Date.now() - started) / 1000)}s)`,
      );
    }
    await Bun.sleep(250);
  }
}
