import type { Frame } from "./bundle";
import { Generator, ID } from "./data";

export type Kind = "web.error" | "web.transaction" | "api.transaction" | "api.error" | "session" | "replay" | "ops.logs";
export const KINDS: Array<[Kind, number]> = [["web.error", 25], ["web.transaction", 25], ["api.transaction", 25], ["api.error", 5], ["session", 12], ["replay", 3], ["ops.logs", 5]];
export const BUCKETS = 220;
export const bucket = (ms: number) => Math.min(BUCKETS - 1, Math.floor(Math.log(ms + 1) / Math.log(1.08)));

export interface Init { index: number; frames: Frame[]; release: string; base: string; keys: Record<"web" | "api" | "ops", string>; cap: number }
export interface StageResult {
  sent: number;
  skipped: number;
  status: Record<string, number>;
  kinds: Record<string, { n: number; failed: number; hist: number[]; max: number }>;
  seconds: Array<{ n: number; failed: number; max: number }>;
}

let init: Init;
let pools: Record<Kind, string[]>;
const weights = KINDS.reduce((sum, [, weight]) => sum + weight, 0);
const draw = (): Kind => {
  let n = Math.random() * weights;
  for (const [kind, weight] of KINDS) if ((n -= weight) < 0) return kind;
  return "session";
};

interface Conn {
  sock: import("bun").Socket<Conn>;
  buf: Buffer;
  busy: boolean;
  dead: boolean;
  startedAt: number;
  done?: (status: string) => void;
}
const idle: Conn[] = [];
let total = 0;

const complete = (buf: Buffer) => {
  const end = buf.indexOf("\r\n\r\n");
  if (end < 0) return;
  const head = buf.subarray(0, end).toString("latin1");
  const length = /content-length: (\d+)/i.exec(head);
  const finished = length ? buf.length >= end + 4 + Number(length[1]) : buf.subarray(end + 4).toString("latin1").endsWith("0\r\n\r\n");
  return finished ? head.slice(9, 12) : undefined;
};

async function open(): Promise<Conn> {
  const url = new URL(init.base);
  total++;
  return Bun.connect<Conn>({
    hostname: url.hostname,
    port: Number(url.port),
    socket: {
      open(sock) {
        sock.data = { sock, buf: Buffer.alloc(0), busy: false, dead: false, startedAt: 0 };
      },
      data(sock, chunk) {
        const conn = sock.data;
        conn.buf = Buffer.concat([conn.buf, chunk]);
        const status = complete(conn.buf);
        if (status && conn.busy) {
          conn.busy = false;
          conn.buf = Buffer.alloc(0);
          idle.push(conn);
          conn.done?.(status);
        }
      },
      close(sock) {
        const conn = sock.data;
        if (!conn || conn.dead) return;
        conn.dead = true;
        total--;
        const at = idle.indexOf(conn);
        if (at >= 0) idle.splice(at, 1);
        if (conn.busy) (conn.busy = false, conn.done?.("network"));
      },
      error() {},
      connectError() {},
    },
  }).then((sock) => sock.data).catch(() => (total--, Promise.reject(new Error("connect"))));
}

const sweep = setInterval(() => {
  const now = performance.now();
  for (const conn of [...busyConns]) if (conn.busy && now - conn.startedAt > 10000) (conn.busy = false, conn.dead = true, total--, busyConns.delete(conn), conn.sock.end(), conn.done?.("timeout"));
}, 500);
const busyConns = new Set<Conn>();
void sweep;

async function stage(rps: number, seconds: number): Promise<StageResult> {
  const result: StageResult = { sent: 0, skipped: 0, status: {}, kinds: {}, seconds: Array.from({ length: seconds + 1 }, () => ({ n: 0, failed: 0, max: 0 })) };
  let inflight = 0;
  let counter = 0;
  const started = performance.now();
  const url = new URL(init.base);
  const fire = (kind: Kind, conn: Conn) => {
    const body = Buffer.from(pools[kind][counter % pools[kind].length]!.replaceAll(ID, `${init.index.toString(16).padStart(2, "0")}${(counter++).toString(16).padStart(30, "0")}`));
    const key = kind.startsWith("web") || kind === "session" || kind === "replay" ? init.keys.web : kind.startsWith("api") ? init.keys.api : init.keys.ops;
    const path = `${url.pathname}/${kind === "ops.logs" ? "otlp/v1/logs" : "envelope/"}?sentry_key=${key}`;
    const head = `POST ${path} HTTP/1.1\r\nHost: ${url.host}\r\nContent-Type: ${kind === "ops.logs" ? "application/json" : "application/x-sentry-envelope"}\r\nContent-Length: ${body.length}\r\n\r\n`;
    const entry = (result.kinds[kind] ??= { n: 0, failed: 0, hist: Array(BUCKETS).fill(0), max: 0 });
    const t = performance.now();
    inflight++;
    conn.busy = true;
    conn.startedAt = t;
    busyConns.add(conn);
    conn.done = (status) => {
      busyConns.delete(conn);
      const took = performance.now() - t;
      const slot = result.seconds[Math.min(seconds, Math.floor((t - started) / 1000))]!;
      result.status[status] = (result.status[status] ?? 0) + 1;
      entry.n++;
      if (status !== "200") (entry.failed++, slot.failed++);
      slot.n++;
      slot.max = Math.max(slot.max, took);
      entry.hist[bucket(took)]!++;
      entry.max = Math.max(entry.max, took);
      inflight--;
    };
    conn.sock.write(head);
    conn.sock.write(body);
  };
  while (performance.now() - started < seconds * 1000) {
    const due = Math.floor(((performance.now() - started) / 1000) * rps);
    while (result.sent + result.skipped < due) {
      const conn = idle.pop();
      if (conn) (result.sent++, fire(draw(), conn));
      else if (total < init.cap) {
        result.sent++;
        const kind = draw();
        inflight++;
        open().then((fresh) => (inflight--, fire(kind, fresh)), () => (inflight--, (result.status.network = (result.status.network ?? 0) + 1)));
      } else result.skipped++;
    }
    await Bun.sleep(1);
  }
  const drainUntil = performance.now() + 15000;
  while (inflight > 0 && performance.now() < drainUntil) await Bun.sleep(20);
  return result;
}

self.onmessage = async (event: MessageEvent<{ init: Init } | { rps: number; seconds: number }>) => {
  if ("init" in event.data) {
    init = event.data.init;
    const gen = new Generator(init.frames, init.release);
    const make = (fn: () => string) => Array.from({ length: 300 }, fn);
    pools = {
      "web.error": make(() => gen.webError(null)),
      "web.transaction": make(() => gen.webTransaction()),
      "api.transaction": make(() => gen.apiTransaction()),
      "api.error": make(() => gen.apiError()),
      session: make(() => gen.session()),
      replay: make(() => gen.replay(ID, 0)),
      "ops.logs": make(() => gen.otlpLogs()),
    };
    postMessage("ready");
  } else postMessage(await stage(event.data.rps, event.data.seconds));
};
