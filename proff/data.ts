import type { Frame } from "./bundle";

const pick = <T>(items: readonly T[]): T => items[Math.floor(Math.random() * items.length)]!;
const hex = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join("");
const between = (a: number, b: number) => a + Math.random() * (b - a);
const now = () => Date.now() / 1000;

export const envelope = (items: Array<[Record<string, unknown>, unknown]>) =>
  [
    JSON.stringify({ event_id: hex(32), sent_at: new Date().toISOString() }),
    ...items.flatMap(([header, payload]) => {
      const text = JSON.stringify(payload);
      return [JSON.stringify({ ...header, length: Buffer.byteLength(text) }), text];
    }),
  ].join("\n");

const ERRORS = [
  ["TypeError", "Cannot read properties of undefined (reading 'map')"],
  ["TypeError", "Cannot read properties of null (reading 'id')"],
  ["TypeError", "undefined is not a function"],
  ["ReferenceError", "chartData is not defined"],
  ["RangeError", "Maximum call stack size exceeded"],
  ["SyntaxError", "Unexpected token '<', \"<!DOCTYPE \"... is not valid JSON"],
  ["Error", "Network request failed"],
  ["Error", "ChunkLoadError: Loading chunk 14 failed"],
  ["Error", "Invalid cart state: quantity must be positive"],
  ["Error", "Payment intent could not be confirmed"],
  ["AbortError", "The operation was aborted"],
  ["NotAllowedError", "play() failed because the user didn't interact with the document first"],
] as const;
const ROUTES = ["/", "/projects/:id", "/projects/:id/apps/:id", "/projects/:id/apps/:id/issues/:id", "/cart", "/checkout", "/orders/:id", "/search", "/account/settings"];
const BROWSERS = ["Chrome 131", "Firefox 133", "Safari 18", "Edge 131", "Chrome Mobile 131"];
const OSES = ["Windows 11", "macOS 15", "Android 15", "iOS 18", "Linux"];
const ENVS = ["production", "production", "production", "staging"];
const DB = ["SELECT * FROM orders WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50", "SELECT p.* FROM products p JOIN inventory i ON i.product_id = p.id WHERE i.stock > 0", "INSERT INTO carts (user_id, items) VALUES ($1, $2)", "UPDATE orders SET status = $1 WHERE id = $2", "SELECT count(*) FROM events WHERE app_id = $1 AND ts > now() - interval '1 day'"];
const HTTP = ["GET https://payments.example.com/v1/intents", "POST https://api.shipping.example.com/rates", "GET https://inventory.internal/stock", "POST https://mail.example.com/send"];

export class Generator {
  private archetypes: Array<{ type: string; value: string; frames: Frame[] }>;
  constructor(frames: Frame[], private release: string, count = 80) {
    const app = frames.filter((f) => f.in_app);
    const lib = frames.filter((f) => !f.in_app);
    this.archetypes = Array.from({ length: count }, (_, i) => {
      const [type, value] = ERRORS[i % ERRORS.length]!;
      const chain = [...Array.from({ length: 2 + (i % 4) }, () => pick(lib.length ? lib : frames)), ...Array.from({ length: 2 + (i % 3) }, () => pick(app.length ? app : frames))];
      return { type, value: i < ERRORS.length ? value : `${value} (#${i})`, frames: chain };
    });
  }

  private user() {
    const id = Math.floor(Math.random() * 5000);
    return { id: `u${id}`, email: `user${id}@example.com`, ip_address: "{{auto}}" };
  }

  private trace() {
    return { trace_id: hex(32), span_id: hex(16), op: "pageload" };
  }

  webError(withReplay: string | null) {
    const a = this.archetypes[Math.floor(Math.pow(Math.random(), 2.5) * this.archetypes.length)]!;
    const id = hex(32);
    const event = {
      event_id: id,
      timestamp: now(),
      platform: "javascript",
      level: pick(["error", "error", "error", "warning", "fatal"]),
      release: this.release,
      environment: pick(ENVS),
      user: this.user(),
      transaction: pick(ROUTES),
      tags: { browser: pick(BROWSERS), os: pick(OSES), locale: pick(["en-US", "pt-PT", "de-DE", "fr-FR"]) },
      request: { url: `https://shop.proff.test${pick(ROUTES)}`, headers: { "User-Agent": "Mozilla/5.0" } },
      sdk: { name: "sentry.javascript.react", version: "8.55.2" },
      contexts: { trace: this.trace(), browser: { name: "Chrome" }, os: { name: "Linux" }, ...(withReplay ? { replay: { replay_id: withReplay } } : {}) },
      breadcrumbs: { values: Array.from({ length: 12 }, (_, i) => ({ timestamp: now() - 12 + i, category: pick(["ui.click", "navigation", "xhr", "console"]), message: `breadcrumb ${i}`, level: "info" })) },
      exception: { values: [{ type: a.type, value: a.value, mechanism: { type: "generic", handled: Math.random() < 0.5 }, stacktrace: { frames: a.frames } }] },
    };
    return envelope([[{ type: "event" }, event]]);
  }

  apiError() {
    const fn = pick(["handleCheckout", "chargeCard", "loadOrders", "reserveStock", "renderInvoice"]);
    const event = {
      event_id: hex(32),
      timestamp: now(),
      platform: "node",
      level: "error",
      release: "orders-api@2.14.0",
      environment: pick(ENVS),
      server_name: `orders-${Math.floor(Math.random() * 4)}`,
      sdk: { name: "sentry.javascript.node", version: "8.55.2" },
      contexts: { trace: { ...this.trace(), op: "http.server" } },
      exception: {
        values: [{ type: pick(["Error", "TypeError", "DatabaseError"]), value: `${fn} failed: ${pick(["timeout", "deadlock detected", "connection reset", "invalid state"])}`, stacktrace: { frames: [{ filename: "node:internal/process/task_queues", function: "processTicksAndRejections", lineno: 95, in_app: false }, { filename: `/srv/app/src/services/${fn}.ts`, function: fn, lineno: 20 + Math.floor(Math.random() * 200), colno: 11, in_app: true }] } }],
      },
    };
    return envelope([[{ type: "event" }, event]]);
  }

  webTransaction() {
    const start = now() - between(0.5, 4);
    const trace = this.trace();
    const spans = [
      ...Array.from({ length: 3 + Math.floor(Math.random() * 6) }, (_, i) => ({ trace_id: trace.trace_id, span_id: hex(16), parent_span_id: trace.span_id, op: pick(["resource.script", "resource.css", "http.client", "ui.react.render"]), description: pick(["/assets/main.js", "/api/projects", "/api/apps", "<ProjectsList>"]), start_timestamp: start + i * 0.05, timestamp: start + i * 0.05 + between(0.02, 0.6) })),
    ];
    const tx = {
      type: "transaction",
      event_id: hex(32),
      platform: "javascript",
      release: this.release,
      environment: pick(ENVS),
      transaction: pick(ROUTES),
      start_timestamp: start,
      timestamp: start + between(0.4, 4),
      user: this.user(),
      tags: { browser: pick(BROWSERS), os: pick(OSES) },
      contexts: { trace: { ...trace, status: pick(["ok", "ok", "ok", "ok", "internal_error"]) } },
      measurements: { lcp: { value: between(300, 4500), unit: "millisecond" }, fcp: { value: between(200, 2500), unit: "millisecond" }, ttfb: { value: between(20, 900), unit: "millisecond" }, cls: { value: Math.random() * 0.3, unit: "" } },
      spans,
    };
    return envelope([[{ type: "transaction" }, tx]]);
  }

  apiTransaction() {
    const start = now() - between(0.1, 2);
    const trace = { ...this.trace(), op: "http.server" };
    let cursor = start;
    const spans = Array.from({ length: 8 + Math.floor(Math.random() * 18) }, () => {
      const isDb = Math.random() < 0.7;
      const duration = isDb ? between(0.001, 0.12) : between(0.02, 0.5);
      const span = { trace_id: trace.trace_id, span_id: hex(16), parent_span_id: trace.span_id, op: isDb ? "db.query" : "http.client", description: isDb ? pick(DB) : pick(HTTP), start_timestamp: cursor, timestamp: cursor + duration, data: isDb ? { "db.system": "postgresql" } : {} };
      cursor += duration * 0.5;
      return span;
    });
    const tx = {
      type: "transaction",
      event_id: hex(32),
      platform: "node",
      release: "orders-api@2.14.0",
      environment: pick(ENVS),
      transaction: pick(["GET /orders", "POST /orders", "GET /orders/:id", "POST /checkout", "GET /products", "GET /inventory/:sku"]),
      start_timestamp: start,
      timestamp: cursor + 0.01,
      contexts: { trace: { ...trace, status: pick(["ok", "ok", "ok", "ok", "ok", "internal_error"]) } },
      spans,
    };
    return envelope([[{ type: "transaction" }, tx]]);
  }

  session() {
    const status = pick(["ok", "ok", "ok", "exited", "exited", "errored", "crashed"]);
    return envelope([[{ type: "session" }, { sid: crypto.randomUUID(), did: `u${Math.floor(Math.random() * 5000)}`, init: true, started: new Date(Date.now() - 60000).toISOString(), timestamp: new Date().toISOString(), status, errors: status === "ok" ? 0 : 1, attrs: { release: this.release, environment: "production" } }]]);
  }

  replay(replayId: string, segment: number) {
    const timestamp = Date.now();
    const recording = [
      { type: 4, data: { href: "https://shop.proff.test/checkout", width: 1280, height: 720 }, timestamp },
      { type: 2, data: { node: { type: 0, id: 1, childNodes: [{ type: 2, id: 2, tagName: "html", attributes: {}, childNodes: [{ type: 2, id: 3, tagName: "body", attributes: {}, childNodes: [{ type: 3, id: 4, textContent: "checkout", isStyle: false }] }] }] }, initialOffset: { top: 0, left: 0 } }, timestamp: timestamp + 1 },
      ...Array.from({ length: 60 }, (_, i) => ({ type: 3, data: { source: 1, positions: [{ x: i * 10, y: i * 5, id: 3, timeOffset: i * 20 }] }, timestamp: timestamp + 10 + i * 20 })),
    ];
    return envelope([
      [{ type: "replay_event" }, { type: "replay_event", replay_id: replayId, segment_id: segment, replay_type: "session", timestamp: timestamp / 1000, urls: ["https://shop.proff.test/checkout"] }],
      [{ type: "replay_recording" }, recording],
    ]);
  }

  otlpLogs() {
    const t = BigInt(Date.now()) * 1_000_000n;
    return JSON.stringify({
      resourceLogs: [
        {
          resource: { attributes: [{ key: "service.name", value: { stringValue: pick(["gateway", "worker", "scheduler"]) } }] },
          scopeLogs: [
            {
              logRecords: Array.from({ length: 5 }, (_, i) => ({
                timeUnixNano: String(t + BigInt(i)),
                severityText: pick(["INFO", "INFO", "INFO", "WARN", "ERROR"]),
                body: { stringValue: pick(["request handled in 38ms", "cache miss for key orders:42", "retrying upstream after 502", "job 8812 finished", "connection pool at 87% capacity"]) },
                attributes: [{ key: "request_id", value: { stringValue: hex(12) } }],
              })),
            },
          ],
        },
      ],
    });
  }
}
