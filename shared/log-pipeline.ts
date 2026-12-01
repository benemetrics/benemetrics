import { RRegex } from "./regex";

export type ParserKind = "json" | "logfmt" | "regex";
export type FieldType =
  "text" | "number" | "boolean" | "timestamp" | "enum" | "map" | "list";
export type Coerce =
  "none" | "level" | "timestamp" | "number" | "boolean" | "lowercase";
export type MappingKind = "field" | "constant" | "expression";

export const RECEIPT_TIME = "$receipt";
export const LEVELS = ["fatal", "error", "warning", "info", "debug"];

export interface TargetField {
  name: string;
  type: FieldType;
  required: boolean;
  default?: string | undefined;
  enumValues?: string[];
}

export interface Mapping {
  target: string;
  kind: MappingKind;
  source?: string;
  value?: string;
  coerce?: Coerce;
}

export interface Pipeline {
  id: string;
  name: string;
  format: ParserKind;
  regex: string;
  targets: TargetField[];
  mappings: Mapping[];
  unmapped: "preserve" | "drop";
  version: number;
  samples: string;
}

export type RecordStatus = "pass" | "defaulted" | "fail";

export interface RecordResult {
  raw: string;
  status: RecordStatus;
  fields: Record<string, unknown>;
  record: Record<string, unknown>;
  missing: string[];
  defaulted: string[];
  extras: string[];
  errors: string[];
  unknownTitle: boolean;
}

export const defaultRegex = String.raw`^(?<ts>\S+ \S+) \[(?<level>\w+)\] (?<svc>[\w-]+): (?<body>.*)$`;

export function flatten(
  obj: Record<string, unknown>,
  prefix = "",
  out: Record<string, unknown> = {},
) {
  for (const [k, v] of Object.entries(obj)) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v))
      flatten(v as Record<string, unknown>, p, out);
    else out[p] = v;
  }
  return out;
}

// Compiled once per pattern: ingest runs the same pattern on every line, and
// compiling costs far more than matching. Bounded, oldest out; a dropped
// pattern's WASM memory is released by its finalizer. A pattern that does not
// compile is kept as its error message.
const compiled = new Map<string, RRegex | string>();

function compile(pattern: string): RRegex | string {
  let entry = compiled.get(pattern);
  if (entry === undefined) {
    try {
      entry = new RRegex(pattern);
    } catch (e) {
      // The engine reports a caret diagram; its last line is the reason.
      entry = String(e instanceof Error ? e.message : e)
        .split("\n")
        .at(-1)!
        .replace(/^error: /, "");
    }
    if (compiled.size >= 256) compiled.delete(compiled.keys().next().value!);
    compiled.set(pattern, entry);
  }
  return entry;
}

/** Save-time gate for user-supplied regexes. Matching is linear-time (see
 * ./regex), so only the length is capped, to bound compile cost. Returns an
 * error message, or null when the pattern is acceptable. */
export function checkLogRegex(pattern: string): string | null {
  if (pattern.length > 256) return "regular expression exceeds 256 characters";
  const re = compile(pattern);
  return typeof re === "string" ? `invalid regular expression: ${re}` : null;
}

export function parseInput(
  line: string,
  format: ParserKind,
  regex: string,
): { fields: Record<string, unknown> } | { error: string } {
  if (format === "json") {
    let o: unknown;
    try {
      o = JSON.parse(line);
    } catch {
      return { error: "Not valid input: line is not valid JSON" };
    }
    if (!o || typeof o !== "object" || Array.isArray(o))
      return { error: "Not valid input: expected a JSON object" };
    return { fields: flatten(o as Record<string, unknown>) };
  }
  if (format === "logfmt") {
    const f = Object.fromEntries(
      [...line.matchAll(/(\w[\w.]*)=("((?:\\.|[^"])*)"|\S+)/g)].map((m) => [
        m[1]!,
        m[3] ?? m[2]!,
      ]),
    );
    return Object.keys(f).length
      ? { fields: f }
      : { error: "Not valid input: no key=value pairs found" };
  }
  const re = compile(regex);
  if (typeof re === "string") return { error: `Invalid pattern: ${re}` };
  if (!re.captureNames().some(Boolean))
    return { error: "Invalid pattern: add named groups like (?<msg>.*)" };
  const m = re.captures(line);
  if (!m) return { error: "No match: the pattern did not match this line" };
  return {
    fields: Object.fromEntries(
      Object.entries(m.name).map(([name, match]) => [name, match.value]),
    ),
  };
}

export function coerceValue(
  v: unknown,
  c: Coerce = "none",
): { value: unknown } | { error: string } {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  switch (c) {
    case "level": {
      const l = s.toLowerCase();
      if (/fatal|crit|panic|emerg/.test(l)) return { value: "fatal" };
      if (/err/.test(l)) return { value: "error" };
      if (/warn/.test(l)) return { value: "warning" };
      if (/info|notice/.test(l)) return { value: "info" };
      if (/debug|trace/.test(l)) return { value: "debug" };
      return { error: `“${s}” is not a known level` };
    }
    case "timestamp": {
      const n = /^\d{10,13}$/.test(s)
        ? Number(s.length === 10 ? Number(s) * 1000 : s)
        : Date.parse(s.includes("T") ? s : s.replace(" ", "T"));
      return Number.isNaN(n)
        ? { error: `“${s}” is not a timestamp` }
        : { value: new Date(n).toISOString() };
    }
    case "number": {
      const n = Number(s);
      return s.trim() === "" || Number.isNaN(n)
        ? { error: `“${s}” is not a number` }
        : { value: n };
    }
    case "boolean": {
      const l = s.toLowerCase();
      if (["true", "1", "yes"].includes(l)) return { value: true };
      if (["false", "0", "no"].includes(l)) return { value: false };
      return { error: `“${s}” is not a boolean` };
    }
    case "lowercase":
      return { value: s.toLowerCase() };
    default:
      return { value: v };
  }
}

const exprRefs = (src: string) =>
  [...src.matchAll(/\$\{([^}]+)\}/g)].map((m) => m[1]!.trim());

function setPath(rec: Record<string, unknown>, path: string, v: unknown) {
  const parts = path.split(".");
  let cur = rec;
  for (const p of parts.slice(0, -1))
    cur = (cur[p] ??= {}) as Record<string, unknown>;
  cur[parts[parts.length - 1]!] = v;
}

export function mappingFor(p: Pipeline, target: string) {
  return p.mappings.find((m) => m.target === target);
}

export function mapRecord(
  raw: string,
  p: Pipeline,
  now = new Date().toISOString(),
): RecordResult {
  const res: RecordResult = {
    raw,
    status: "pass",
    fields: {},
    record: {},
    missing: [],
    defaulted: [],
    extras: [],
    errors: [],
    unknownTitle: false,
  };
  const parsed = parseInput(raw, p.format, p.regex);
  if ("error" in parsed) {
    res.errors.push(parsed.error);
    res.status = "fail";
    return res;
  }
  res.fields = parsed.fields;
  for (const t of p.targets) {
    const m = mappingFor(p, t.name);
    let v: unknown;
    if (m?.kind === "constant") v = m.value || undefined;
    else if (m?.kind === "field" && m.source) v = parsed.fields[m.source];
    else if (m?.kind === "expression" && m.source) {
      v = exprRefs(m.source).every((r) => parsed.fields[r] !== undefined)
        ? m.source.replace(/\$\{([^}]+)\}/g, (_, k: string) =>
            String(parsed.fields[k.trim()]),
          )
        : undefined;
    }
    if (v === undefined || v === null || v === "") {
      if (t.default) {
        res.defaulted.push(t.name);
        setPath(
          res.record,
          t.name,
          t.default === RECEIPT_TIME ? now : t.default,
        );
      } else if (t.required) res.missing.push(t.name);
      continue;
    }
    const c = coerceValue(v, m?.coerce);
    if ("error" in c) {
      res.errors.push(`${t.name}: ${c.error}`);
      continue;
    }
    if (
      t.type === "enum" &&
      t.enumValues?.length &&
      !t.enumValues.includes(String(c.value))
    ) {
      res.errors.push(
        `${t.name}: “${String(c.value)}” is not one of ${t.enumValues.join(", ")}`,
      );
      continue;
    }
    setPath(res.record, t.name, c.value);
  }
  const used = new Set(
    p.mappings.flatMap((m) =>
      !m.source
        ? []
        : m.kind === "field"
          ? [m.source]
          : m.kind === "expression"
            ? exprRefs(m.source)
            : [],
    ),
  );
  res.extras = Object.keys(parsed.fields).filter((k) => !used.has(k));
  if (p.unmapped === "preserve" && res.extras.length)
    res.record["extra"] = Object.fromEntries(
      res.extras.map((k) => [k, parsed.fields[k]]),
    );
  for (const f of res.missing)
    res.errors.push(`Missing obligatory field: ${f}`);
  if (res.missing.includes("message")) res.unknownTitle = true;
  res.status = res.errors.length
    ? "fail"
    : res.defaulted.some((d) => p.targets.find((t) => t.name === d)?.required)
      ? "defaulted"
      : "pass";
  return res;
}

export function runBatch(p: Pipeline, now?: string) {
  const results = p.samples
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => mapRecord(l, p, now));
  return {
    results,
    passed: results.filter((r) => r.status === "pass").length,
    defaulted: results.filter((r) => r.status === "defaulted").length,
    failed: results.filter((r) => r.status === "fail").length,
  };
}

const SUGGEST: Record<string, { names: string[]; coerce?: Coerce }> = {
  message: { names: ["message", "msg", "body", "text", "log"] },
  level: { names: ["level", "severity", "lvl", "loglevel"], coerce: "level" },
  timestamp: {
    names: ["timestamp", "ts", "time", "@timestamp", "date"],
    coerce: "timestamp",
  },
  event_id: { names: ["event_id", "id", "request_id"] },
  environment: { names: ["environment", "env"] },
  release: { names: ["release", "version"] },
  user: { names: ["user", "user.id", "user_id", "uid"] },
  "tags.service": { names: ["service", "svc", "service.name", "app"] },
  "tags.host": { names: ["host", "hostname"] },
  "tags.region": { names: ["region"] },
  trace_id: { names: ["trace_id", "traceId", "trace.id"] },
  span_id: { names: ["span_id", "spanId", "span.id"] },
  logger: { names: ["logger", "logger_name"] },
};

export function suggestMappings(p: Pipeline, available: string[]) {
  const kept: string[] = [];
  const suggested: string[] = [];
  const mappings = [...p.mappings];
  for (const t of p.targets) {
    const cur = mappings.find((m) => m.target === t.name);
    if (cur && (cur.kind !== "field" || cur.source)) {
      kept.push(t.name);
      continue;
    }
    const hint = SUGGEST[t.name];
    const src = hint?.names.find((n) => available.includes(n));
    if (!src) continue;
    const m: Mapping = {
      target: t.name,
      kind: "field",
      source: src,
      ...(hint?.coerce ? { coerce: hint.coerce } : {}),
    };
    if (cur) mappings[mappings.indexOf(cur)] = m;
    else mappings.push(m);
    suggested.push(t.name);
  }
  return { pipeline: { ...p, mappings }, kept, suggested };
}

export function availableSources(p: Pipeline) {
  const s = new Set<string>();
  for (const l of p.samples
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean)) {
    const r = parseInput(l, p.format, p.regex);
    if ("fields" in r) Object.keys(r.fields).forEach((k) => s.add(k));
  }
  return [...s];
}

export const baselineTargets = (): TargetField[] => [
  { name: "message", type: "text", required: true },
  {
    name: "level",
    type: "enum",
    required: true,
    default: "error",
    enumValues: [...LEVELS],
  },
  {
    name: "timestamp",
    type: "timestamp",
    required: true,
    default: RECEIPT_TIME,
  },
  { name: "event_id", type: "text", required: false },
  { name: "environment", type: "text", required: false },
  { name: "release", type: "text", required: false },
  { name: "user", type: "text", required: false },
  { name: "tags.service", type: "text", required: false },
  { name: "tags.host", type: "text", required: false },
  { name: "culprit", type: "text", required: false },
  { name: "logger", type: "text", required: false },
  { name: "trace_id", type: "text", required: false },
  { name: "span_id", type: "text", required: false },
];

export const sampleLogs: Record<ParserKind, string> = {
  json: [
    `{"ts":"2026-10-28T23:01:02Z","severity":"ERROR","body":"payment 4821 failed: card_declined","service":{"name":"checkout"},"host":"web-1","context":{"request":{"id":"req_81f"}}}`,
    `{"ts":"2026-10-28T23:01:09Z","severity":"warn","body":"slow query 1840ms","service":{"name":"orders"},"host":"db-2"}`,
    `{"severity":"FATAL","body":"db pool exhausted","service":{"name":"orders"}}`,
    `{"ts":"2026-10-28T23:02:14Z","severity":"error","service":{"name":"checkout"}}`,
    `not json at all`,
  ].join("\n"),
  logfmt: [
    `time=2026-10-28T23:01:02Z level=error msg="payment 4821 failed: card_declined" svc=checkout`,
    `time=2026-10-28T23:02:11Z level=fatal msg="db pool exhausted" svc=orders`,
    `level=loud msg="weird level" svc=orders`,
  ].join("\n"),
  regex: [
    `2026-10-28 23:01:02 [ERROR] checkout: payment 4821 failed: card_declined`,
    `2026-10-28 23:02:11 [FATAL] orders: db pool exhausted after 30000ms`,
    `garbage line without structure`,
  ].join("\n"),
};

export function newPipeline(
  id: string,
  name: string,
  format: ParserKind = "json",
): Pipeline {
  const base: Pipeline = {
    id,
    name,
    format,
    regex: defaultRegex,
    targets: baselineTargets(),
    mappings: [],
    unmapped: "drop",
    version: 1,
    samples: sampleLogs[format],
  };
  return suggestMappings(base, availableSources(base)).pipeline;
}
