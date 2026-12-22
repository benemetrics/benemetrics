import type { LogConfig, Platform } from "shared/apps";
import { frameKey, minify } from "./sourcemaps";

export interface Ctx {
  release: string;
  environment: string;
  now: number;
}

export const hex = (bytes: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

export const pick = <T>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)]!;

export function envelope(items: { type: string; payload: unknown }[]): string {
  const eventId = (items[0]?.payload as { event_id?: string } | undefined)?.event_id ?? hex(16);
  const lines = [JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString() })];
  for (const { type, payload } of items) {
    const body = JSON.stringify(payload);
    lines.push(
      JSON.stringify({ type, content_type: "application/json", length: Buffer.byteLength(body) }),
      body,
    );
  }
  return lines.join("\n");
}

const users = ["ana", "bruno", "carla", "diego", "elena", "farid", "gina", "hugo", "iris", "joao", "kira", "luca"].map(
  (name, index) => ({
    id: `u-${1000 + index}`,
    username: name,
    email: `${name}@example.com`,
    ip_address: `203.0.113.${10 + index}`,
  }),
);

const browsers = [
  { name: "Chrome", version: "131.0", os: { name: "Windows", version: "11" } },
  { name: "Firefox", version: "133.0", os: { name: "Linux", version: "6.11" } },
  { name: "Safari", version: "18.1", os: { name: "macOS", version: "15.1" } },
  { name: "Edge", version: "131.0", os: { name: "Windows", version: "10" } },
];

const devices = [
  { model: "Pixel 8", os: { name: "Android", version: "15" } },
  { model: "Galaxy S24", os: { name: "Android", version: "14" } },
  { model: "iPhone 15", os: { name: "iOS", version: "18.1" } },
];

export interface ErrorKind {
  platform: Platform;
  type: string;
  value: string;
  culprit: string;
  level: "fatal" | "error" | "warning";
  handled: boolean;
  weight: number;
  frames: [file: string, fn: string, line: number, inApp: boolean][];
  code: [string, string, string, string];
}

export const errorKinds: ErrorKind[] = [
  {
    platform: "frontend",
    type: "TypeError",
    value: "Cannot read properties of undefined (reading 'items')",
    culprit: "CartSummary",
    level: "error",
    handled: false,
    weight: 10,
    frames: [
      ["node_modules/react-dom/cjs/react-dom.production.js", "performWorkUntilDeadline", 2412, false],
      ["src/pages/Checkout.tsx", "Checkout", 88, true],
      ["src/components/CartSummary.tsx", "CartSummary", 41, true],
    ],
    code: ["function CartSummary({ cart }) {", "  const total = cart.discount ?? 0;", "  const lines = toLines(cart.items);", "  return <Summary lines={lines} total={total} />;"],
  },
  {
    platform: "frontend",
    type: "ChunkLoadError",
    value: "Loading chunk 482 failed",
    culprit: "router",
    level: "error",
    handled: true,
    weight: 4,
    frames: [
      ["src/router/lazy.ts", "loadRoute", 17, true],
      ["node_modules/webpack/runtime.js", "__webpack_require__.e", 203, false],
    ],
    code: ["export const loadRoute = (name) =>", "  import(`./pages/${name}`)", "    .catch(retryOnce);", "export default loadRoute;"],
  },
  {
    platform: "frontend",
    type: "RangeError",
    value: "Invalid array length",
    culprit: "ProductGrid",
    level: "warning",
    handled: true,
    weight: 3,
    frames: [
      ["src/pages/Products.tsx", "Products", 52, true],
      ["src/components/ProductGrid.tsx", "pad", 29, true]],
    code: ["const pad = (rows, columns) => {", "  const missing = columns - (rows.length % columns);", "  return rows.concat(new Array(missing - 1));", "};"],
  },
  {
    platform: "frontend",
    type: "ReferenceError",
    value: "analytics is not defined",
    culprit: "trackPurchase",
    level: "fatal",
    handled: false,
    weight: 1,
    frames: [
      ["src/pages/Thanks.tsx", "Thanks", 24, true],
      ["src/lib/track.ts", "trackPurchase", 12, true]],
    code: ["export function trackPurchase(order) {", "  const payload = toPayload(order);", "  analytics.track('purchase', payload);", "}"],
  },
  {
    platform: "backend",
    type: "ConnectionError",
    value: "connect ECONNREFUSED 10.0.4.12:5432",
    culprit: "OrderRepository.save",
    level: "error",
    handled: false,
    weight: 8,
    frames: [
      ["node_modules/pg-pool/index.js", "connect", 218, false],
      ["src/db/orders.ts", "save", 54, true],
      ["src/routes/orders.ts", "createOrder", 31, true],
    ],
    code: ["async function save(order) {", "  const client = await pool.connect();", "  await client.query(INSERT_ORDER, toRow(order));", "  return order.id;"],
  },
  {
    platform: "backend",
    type: "TimeoutError",
    value: "payments upstream timed out after 5000ms",
    culprit: "PaymentsClient.charge",
    level: "error",
    handled: true,
    weight: 6,
    frames: [
      ["src/clients/payments.ts", "charge", 73, true],
      ["src/routes/checkout.ts", "pay", 22, true],
    ],
    code: ["const response = await fetch(PAYMENTS_URL, {", "  signal: AbortSignal.timeout(5000),", "  body: JSON.stringify(charge),", "});"],
  },
  {
    platform: "backend",
    type: "ValidationError",
    value: "\"email\" must be a valid email",
    culprit: "validateSignup",
    level: "warning",
    handled: true,
    weight: 5,
    frames: [
      ["src/routes/signup.ts", "signup", 14, true],
      ["src/validation/signup.ts", "validateSignup", 19, true]],
    code: ["export function validateSignup(input) {", "  const result = signupSchema.safeParse(input);", "  if (!result.success) throw new ValidationError(result.error);", "  return result.data;"],
  },
  {
    platform: "backend",
    type: "Error",
    value: "Unhandled promise rejection: inventory sync failed",
    culprit: "syncInventory",
    level: "fatal",
    handled: false,
    weight: 1,
    frames: [
      ["node:internal/timers", "processTimers", 505, false],
      ["src/jobs/inventory.ts", "syncInventory", 66, true]],
    code: ["async function syncInventory() {", "  const stock = await warehouse.fetchStock();", "  if (!stock.ok) throw new Error('inventory sync failed');", "  await db.stock.replace(stock.rows);"],
  },
  {
    platform: "mobile",
    type: "NullPointerException",
    value: "Attempt to invoke virtual method 'String User.getName()' on a null object reference",
    culprit: "ProfileFragment.render",
    level: "fatal",
    handled: false,
    weight: 5,
    frames: [
      ["android/os/Handler.java", "dispatchMessage", 106, false],
      ["com/example/shop/ui/ProfileFragment.kt", "render", 142, true],
    ],
    code: ["fun render(user: User?) {", "  title.text = greeting(user)", "  name.text = user!!.getName()", "  avatar.load(user.avatarUrl)"],
  },
  {
    platform: "mobile",
    type: "OutOfMemoryError",
    value: "Failed to allocate a 33177612 byte allocation",
    culprit: "ImageCache.decode",
    level: "error",
    handled: false,
    weight: 3,
    frames: [
      ["com/example/shop/ui/GalleryFragment.kt", "bind", 61, true],
      ["com/example/shop/image/ImageCache.kt", "decode", 88, true]],
    code: ["fun decode(bytes: ByteArray): Bitmap {", "  val options = BitmapFactory.Options()", "  return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)", "}"],
  },
  {
    platform: "mobile",
    type: "IllegalStateException",
    value: "Fragment CheckoutFragment not attached to an activity",
    culprit: "CheckoutFragment.onPaid",
    level: "warning",
    handled: true,
    weight: 2,
    frames: [
      ["com/example/shop/checkout/PaymentCallback.kt", "onResult", 33, true],
      ["com/example/shop/checkout/CheckoutFragment.kt", "onPaid", 57, true]],
    code: ["private fun onPaid(order: Order) {", "  val host = requireActivity()", "  host.startActivity(receipt(order))", "}"],
  },
];

const framesOf = (platform: Platform) =>
  errorKinds.filter((kind) => kind.platform === platform).flatMap((kind) => kind.frames);

const calls = (code: string) => [...code.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)].map((match) => match[1]!);

function sourcesOf(platform: Platform) {
  const files = new Map<string, Map<number, string>>();
  const extra: [string, string, number, boolean][] = [];
  const put = (file: string, line: number, text: string) => {
    const lines = files.get(file) ?? new Map<number, string>();
    files.set(file, lines);
    if (!lines.has(line)) lines.set(line, text);
  };
  const defined = new Set(["if", "for", "while", "switch", "catch", "return", "Array", "fetch", "Error", "ValidationError", "Promise"]);
  let helper = 1;
  let entry = 1;
  for (const kind of errorKinds.filter((kind) => kind.platform === platform)) {
    kind.frames.forEach(([file, fn, line, inApp], index) => {
      if (!inApp) return;
      const callee = kind.frames[index + 1];
      if (callee) {
        put(file, line - 1, `export function ${fn}(props) {`);
        put(file, line, `  const result = ${callee[1].split(".").at(-1)}(props);`);
        put(file, line + 1, "  return result;");
        put(file, line + 2, "}");
        return;
      }
      kind.code.forEach((text, offset) => put(file, line - 2 + offset, text));
      const code = kind.code.join("\n");
      for (let open = code.split("{").length - code.split("}").length, extra = 0; extra < open; extra++)
        put(file, line + 2 + extra, "}");
      const own = fn.split(".").at(-1)!;
      for (const name of new Set(calls(code))) {
        if (defined.has(name) || name === own || kind.frames.some(([, other]) => other.split(".").at(-1) === name)) continue;
        defined.add(name);
        put(`src/lib/helpers.ts`, helper, `export function ${name}(input) {`);
        put(`src/lib/helpers.ts`, helper + 1, "  return input;");
        put(`src/lib/helpers.ts`, helper + 2, "}");
        extra.push(["src/lib/helpers.ts", name, helper, true]);
        helper += 4;
      }
      put("src/entry.ts", entry, `export function run${own[0]!.toUpperCase()}${own.slice(1)}(request) {`);
      put("src/entry.ts", entry + 1, `  return ${own}(request.body);`);
      put("src/entry.ts", entry + 2, "}");
      extra.push(["src/entry.ts", `run${own[0]!.toUpperCase()}${own.slice(1)}`, entry, true]);
      entry += 4;
    });
  }
  return { files, extra };
}

const sources = { frontend: sourcesOf("frontend"), backend: sourcesOf("backend") };

export const bundles = {
  frontend: minify([...framesOf("frontend"), ...sources.frontend.extra], "https://shop.example.com/assets/app.min.js", "~/assets/app.min.js", sources.frontend.files),
  backend: minify([...framesOf("backend"), ...sources.backend.extra], "/srv/orders-api/dist/server.min.js", "~/server.min.js", sources.backend.files),
};

const breadcrumbs = (now: number, route: string) => ({
  values: [
    { timestamp: now / 1000 - 12, category: "navigation", type: "navigation", data: { from: "/", to: route } },
    { timestamp: now / 1000 - 8, category: "ui.click", type: "default", message: "button#add-to-cart" },
    { timestamp: now / 1000 - 5, category: "xhr", type: "http", data: { method: "GET", url: "/api/cart", status_code: 200 } },
    { timestamp: now / 1000 - 1, category: "console", level: "warning", message: "cart totals are stale" },
  ],
});

export function errorEvent(
  kind: ErrorKind,
  ctx: Ctx,
  extra: { replayId?: string; userIndex?: number } = {},
): Record<string, unknown> {
  const user = users[(extra.userIndex ?? Math.floor(Math.random() * users.length)) % users.length]!;
  const browser = pick(browsers);
  const device = pick(devices);
  const route = pick(["/checkout", "/cart", "/account", "/products"]);
  const bundle = kind.platform === "frontend" || kind.platform === "backend" ? bundles[kind.platform] : undefined;
  const frames = kind.frames.map(([filename, fn, lineno, inApp], index) =>
    bundle
      ? { filename: bundle.filename, function: fn, lineno: 1, colno: bundle.columns.get(frameKey(filename, fn, lineno))!, in_app: inApp }
      : {
          filename,
          function: fn,
          lineno,
          colno: 7 + (lineno % 23),
          in_app: inApp,
          ...(index === kind.frames.length - 1
            ? { context_line: kind.code[2], pre_context: kind.code.slice(0, 2), post_context: [kind.code[3]] }
            : {}),
        },
  );
  const environment = {
    frontend: {
      browser: { name: browser.name, version: browser.version },
      os: browser.os,
      tags: { browser: `${browser.name} ${browser.version}`, os: `${browser.os.name} ${browser.os.version}` },
    },
    backend: {
      runtime: { name: "node", version: "22.11.0" },
      os: { name: "Linux", version: "6.8" },
      tags: { runtime: "node 22.11.0", server_name: `api-${1 + Math.floor(Math.random() * 3)}` },
    },
    mobile: {
      device: { model: device.model },
      os: device.os,
      tags: { device: device.model, os: `${device.os.name} ${device.os.version}` },
    },
  }[kind.platform as "frontend" | "backend" | "mobile"]!;
  const { tags, ...contexts } = environment;
  return {
    event_id: hex(16),
    timestamp: ctx.now / 1000,
    platform: { frontend: "javascript", backend: "node", mobile: "java" }[kind.platform as "frontend" | "backend" | "mobile"],
    level: kind.level,
    release: ctx.release,
    environment: ctx.environment,
    transaction: route,
    user,
    tags: { ...tags, handled: String(kind.handled) },
    contexts: {
      ...contexts,
      trace: { trace_id: hex(16), span_id: hex(8) },
      ...(extra.replayId ? { replay: { replay_id: extra.replayId } } : {}),
    },
    ...(kind.platform === "frontend"
      ? {
          request: {
            url: `https://shop.example.com${route}`,
            method: "GET",
            headers: { "User-Agent": `${browser.name}/${browser.version}` },
          },
        }
      : {}),
    breadcrumbs: breadcrumbs(ctx.now, route),
    exception: {
      values: [
        {
          type: kind.type,
          value: kind.value,
          mechanism: { type: kind.handled ? "generic" : "onerror", handled: kind.handled },
          stacktrace: { frames },
        },
      ],
    },
  };
}

const spanKinds = [
  ["db.query", "SELECT * FROM orders WHERE user_id = $1"],
  ["db.query", "UPDATE carts SET total = $1 WHERE id = $2"],
  ["cache.redis", "GET cart:{id}"],
  ["http.client", "POST https://payments.example.com/charge"],
] as const;

export function transaction(name: string, ctx: Ctx, durationMs: number, vitals = false) {
  const traceId = hex(16);
  const rootId = hex(8);
  const start = ctx.now / 1000 - durationMs / 1000;
  let cursor = start;
  const spans = spanKinds.slice(0, 2 + Math.floor(Math.random() * 3)).map(([op, description]) => {
    const length = (durationMs / 1000) * (0.1 + Math.random() * 0.2);
    const span = {
      span_id: hex(8),
      parent_span_id: rootId,
      trace_id: traceId,
      op,
      description,
      start_timestamp: cursor,
      timestamp: cursor + length,
      status: "ok",
    };
    cursor += length;
    return span;
  });
  return {
    type: "transaction",
    event_id: hex(16),
    transaction: name,
    start_timestamp: start,
    timestamp: ctx.now / 1000,
    platform: "javascript",
    release: ctx.release,
    environment: ctx.environment,
    user: pick(users),
    tags: { route: name },
    contexts: {
      trace: {
        trace_id: traceId,
        span_id: rootId,
        op: vitals ? "pageload" : "http.server",
        status: durationMs > 2500 ? "deadline_exceeded" : "ok",
      },
    },
    spans,
    ...(vitals
      ? {
          measurements: {
            lcp: { value: 900 + Math.random() * 2600, unit: "millisecond" },
            fcp: { value: 400 + Math.random() * 1200, unit: "millisecond" },
            ttfb: { value: 80 + Math.random() * 500, unit: "millisecond" },
            cls: { value: Math.random() * 0.2, unit: "" },
          },
        }
      : {}),
  };
}

type SdkPlatform = Exclude<Platform, "service" | "ai">;

export function pickKind(platform: SdkPlatform): ErrorKind {
  const kinds = errorKinds.filter((kind) => kind.platform === platform);
  let left = Math.random() * kinds.reduce((sum, kind) => sum + kind.weight, 0);
  return kinds.find((kind) => (left -= kind.weight) < 0) ?? kinds[0]!;
}

const transactionNames: Record<SdkPlatform, string[]> = {
  frontend: ["/", "/products", "/checkout", "/account"],
  backend: ["GET /api/cart", "POST /api/orders", "GET /api/products/:id", "POST /api/payments"],
  mobile: ["MainActivity.onCreate", "CheckoutFragment.load"],
};

export const randomTransaction = (platform: SdkPlatform, ctx: Ctx) =>
  transaction(
    pick(transactionNames[platform]),
    ctx,
    Math.round(60 + Math.random() ** 3 * 3500),
    platform === "frontend",
  );

export const randomSession = (ctx: Ctx) =>
  session(pick(["ok", "ok", "ok", "ok", "ok", "ok", "exited", "errored", "crashed"] as const), ctx, true);

export function session(
  status: "ok" | "exited" | "errored" | "crashed" | "abnormal",
  ctx: Ctx,
  init: boolean,
) {
  const duration = 20 + Math.floor(Math.random() * 600);
  return {
    sid: crypto.randomUUID(),
    did: pick(users).id,
    init,
    started: new Date(ctx.now - duration * 1000).toISOString(),
    timestamp: new Date(ctx.now).toISOString(),
    status,
    errors: status === "ok" || status === "exited" ? 0 : 1,
    duration,
    attrs: { release: ctx.release, environment: ctx.environment },
  };
}

export function feedback(eventId: string, ctx: Ctx) {
  const user = pick(users);
  const message = pick([
    "The checkout button did nothing, I had to reload twice.",
    "Cart total changed after I added the coupon.",
    "Loved the new product page, but it is slow on mobile.",
    "I was charged twice for one order.",
  ]);
  return {
    event_id: hex(16),
    timestamp: ctx.now / 1000,
    level: "info",
    platform: "javascript",
    release: ctx.release,
    environment: ctx.environment,
    message,
    user,
    contexts: {
      feedback: {
        message,
        contact_email: user.email,
        name: user.username,
        associated_event_id: eventId,
        url: "https://shop.example.com/checkout",
        source: "widget",
      },
    },
  };
}

const page = (title: string) => ({
  type: 0,
  id: 1,
  childNodes: [
    {
      type: 2,
      id: 2,
      tagName: "html",
      attributes: { lang: "en" },
      childNodes: [
        { type: 2, id: 3, tagName: "head", attributes: {}, childNodes: [] },
        {
          type: 2,
          id: 4,
          tagName: "body",
          attributes: { style: "font-family:sans-serif;padding:24px" },
          childNodes: [
            {
              type: 2,
              id: 5,
              tagName: "h1",
              attributes: {},
              childNodes: [{ type: 3, id: 6, textContent: title }],
            },
            {
              type: 2,
              id: 7,
              tagName: "p",
              attributes: {},
              childNodes: [{ type: 3, id: 8, textContent: "Total: $0.00" }],
            },
            {
              type: 2,
              id: 9,
              tagName: "button",
              attributes: { style: "padding:8px 16px" },
              childNodes: [{ type: 3, id: 10, textContent: "Pay now" }],
            },
          ],
        },
      ],
    },
  ],
});

export function replayItems(replayId: string, segment: number, ctx: Ctx) {
  const start = ctx.now + segment * 5000;
  const moves = Array.from({ length: 12 }, (_, index) => ({
    x: 120 + index * 38,
    y: 200 + Math.round(Math.sin(index / 2) * 40),
    id: 4,
    timeOffset: -(12 - index) * 40,
  }));
  const recording = [
    ...(segment === 0
      ? [
          { type: 4, data: { href: "https://shop.example.com/checkout", width: 1280, height: 720 }, timestamp: start },
          { type: 2, data: { node: page("Checkout"), initialOffset: { top: 0, left: 0 } }, timestamp: start + 1 },
        ]
      : []),
    { type: 3, data: { source: 1, positions: moves }, timestamp: start + 600 },
    { type: 3, data: { source: 2, type: 2, id: 9, x: 560, y: 220 }, timestamp: start + 1400 },
    {
      type: 3,
      data: {
        source: 0,
        texts: [{ id: 8, value: `Total: $${(20 + segment * 12.5).toFixed(2)}` }],
        attributes: [],
        removes: [],
        adds: [],
      },
      timestamp: start + 2200,
    },
    { type: 3, data: { source: 3, id: 4, x: 0, y: 140 + segment * 60 }, timestamp: start + 3000 },
  ];
  return [
    {
      type: "replay_event",
      payload: {
        type: "replay_event",
        replay_id: replayId,
        segment_id: segment,
        replay_type: "session",
        replay_start_timestamp: ctx.now / 1000,
        urls: ["https://shop.example.com/checkout"],
        error_ids: [],
        trace_ids: [],
        platform: "javascript",
        release: ctx.release,
        environment: ctx.environment,
        timestamp: start / 1000,
      },
    },
    { type: "replay_recording", payload: recording },
  ];
}

const services = ["checkout", "inventory", "notifier"];
const hosts = ["svc-1", "svc-2", "svc-3"];
const lines = {
  info: [
    "request completed in 34ms",
    "order created",
    "cache warmed",
    "job finished",
    "healthcheck ok",
    "user signed in",
  ],
  warning: ["slow query took 1.2s", "retrying upstream call", "queue depth above 100"],
  error: [
    "payment provider returned 502",
    "failed to write order to the database",
    "inventory sync failed",
    "could not reach the notification service",
  ],
  debug: ["cache miss for cart", "loaded 14 feature flags"],
} as const;

export function logLine(ctx: Ctx, level: keyof typeof lines): string {
  return JSON.stringify({
    ts: new Date(ctx.now).toISOString(),
    level,
    service: pick(services),
    host: pick(hosts),
    logger: pick(["http", "worker", "db"]),
    msg: pick(lines[level]),
  });
}

export const logConfig: LogConfig = {
  format: "json",
  regex: "",
  mappings: [
    { target: "message", kind: "field", source: "msg" },
    { target: "level", kind: "field", source: "level", coerce: "level" },
    { target: "timestamp", kind: "field", source: "ts", coerce: "timestamp" },
    { target: "tags.service", kind: "field", source: "service" },
    { target: "tags.host", kind: "field", source: "host" },
    { target: "logger", kind: "field", source: "logger" },
  ],
  unmapped: "drop",
  version: 1,
};

export function metricsText({ ctx, tick }: { ctx: Ctx; tick: number }): string {
  const wave = (period: number, low: number, high: number) =>
    low + ((Math.sin((tick * Math.PI * 2) / period) + 1) / 2) * (high - low);
  const out: string[] = [];
  const family = (name: string, kind: string, help: string, series: [string, number][]) => {
    out.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${kind}`);
    for (const [labels, value] of series) out.push(`${name}${labels} ${value}`);
  };
  family("demo_http_requests_total", "counter", "Requests served.", [
    ['{route="/api/cart",method="GET",status="200"}', tick * 41],
    ['{route="/api/cart",method="POST",status="200"}', tick * 12],
    ['{route="/api/orders",method="POST",status="201"}', tick * 5],
    ['{route="/api/orders",method="POST",status="500"}', Math.floor(tick / 6)],
  ]);
  family("demo_queue_depth", "gauge", "Jobs waiting.", [["", Math.round(wave(30, 2, 90))]]);
  family("demo_memory_bytes", "gauge", "Resident memory.", [
    ["", Math.round(220_000_000 + wave(45, 0, 90_000_000))],
  ]);
  family("demo_cpu_usage_ratio", "gauge", "CPU in use.", [["", Number(wave(20, 0.08, 0.72).toFixed(3))]]);
  family("demo_request_duration_seconds", "histogram", "Request time.", [
    ['_bucket{le="0.1"}', tick * 30],
    ['_bucket{le="0.5"}', tick * 52],
    ['_bucket{le="+Inf"}', tick * 58],
    ["_sum", Number((tick * 6.4).toFixed(2))],
    ["_count", tick * 58],
  ]);
  family("demo_build_info", "gauge", "The running release.", [
    [`{release="${ctx.release}",environment="${ctx.environment}"}`, 1],
  ]);
  return `${out.join("\n")}\n`;
}
