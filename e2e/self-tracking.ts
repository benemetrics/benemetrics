import { afterAll, beforeAll } from "bun:test";
import { appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startCaptureListener, type CaptureListener } from "./capture-listener";

type Claim = { matcher: RegExp; count: number };
type Shared = { listener: CaptureListener; claims: Claim[]; logged: boolean };

const global = globalThis as typeof globalThis & { __selfTracking?: Shared };
global.__selfTracking ??= { listener: startCaptureListener(), claims: [], logged: false };
const shared = global.__selfTracking;

export const listener = shared.listener;
export const performanceLog = process.env.SELF_TRACKING_LOG ?? join(tmpdir(), "benemetrics-self-tracking.jsonl");

if (!shared.logged) {
  shared.logged = true;
  await Bun.write(performanceLog, "");
}

process.env.SENTRY_DSN = listener.dsn;
process.env.SENTRY_DSN_FRONTEND = listener.dsn;
const { observability } = await import("../backend/observability");

export function claimErrors(matcher: RegExp, count: number): void {
  shared.claims.push({ matcher, count });
}

let mark = 0;
let transactionMark = 0;

beforeAll(() => {
  mark = listener.errors().length;
  transactionMark = listener.transactions().length;
  shared.claims = [];
});

afterAll(async () => {
  await observability.flush();
  const lines = listener.transactions().slice(transactionMark).map((transaction) => `${JSON.stringify(transaction)}\n`);
  await appendFile(performanceLog, lines.join(""));
  const unclaimed = listener.errors().slice(mark);
  const failures: string[] = [];
  for (const { matcher, count } of shared.claims) {
    const matched = unclaimed.filter((error) => matcher.test(error.message)).slice(0, count);
    if (matched.length < count) failures.push(`claim ${matcher} expected ${count} errors, matched ${matched.length}`);
    for (const error of matched) unclaimed.splice(unclaimed.indexOf(error), 1);
  }
  for (const error of unclaimed) failures.push(`unclaimed error: ${error.message}`);
  if (failures.length) throw new Error(`Self-tracking found unexpected errors:\n${failures.join("\n")}`);
});
