import type { EnvelopeHeader } from "../protocol/envelope-header";
import type { ItemHeader } from "../protocol/item-header";

export interface ParsedItem {
  header: ItemHeader;
  payload: unknown;
}

export interface ParsedEnvelope {
  header: EnvelopeHeader;
  items: ParsedItem[];
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function looksLikeItemHeader(line: string): boolean {
  try {
    const value = JSON.parse(line) as Record<string, unknown> | null;
    return (
      !!value &&
      typeof value === "object" &&
      typeof value.type === "string" &&
      (typeof value.length === "number" ||
        typeof value.content_type === "string")
    );
  } catch {
    return false;
  }
}

export function parseEnvelope(raw: string): ParsedEnvelope | null {
  try {
    const bytes = new TextEncoder().encode(raw);
    const decoder = new TextDecoder();
    let offset = 0;
    const nextLine = (): string | null => {
      if (offset >= bytes.length) return null;
      const end = bytes.indexOf(0x0a, offset);
      const text = decoder.decode(
        bytes.subarray(offset, end === -1 ? bytes.length : end),
      );
      offset = end === -1 ? bytes.length : end + 1;
      return text;
    };
    const headerLine = nextLine();
    if (headerLine === null) return null;
    const header = JSON.parse(headerLine || "{}") as EnvelopeHeader;
    if (!header || typeof header !== "object" || Array.isArray(header))
      return null;
    const items: ParsedItem[] = [];
    while (offset < bytes.length) {
      const itemHeaderLine = nextLine();
      if (itemHeaderLine === null) break;
      if (!itemHeaderLine.trim()) continue;
      let itemHeader: ItemHeader;
      try {
        itemHeader = JSON.parse(itemHeaderLine) as ItemHeader;
      } catch {
        break;
      }
      // A zero-length item is normally an empty placeholder, but some SDKs
      // send `length: 0` and put the payload on the following line. Peek at
      // the next line: if it is another item header, drop this item and let
      // the loop consume the header; otherwise treat the line as the payload.
      const rawLength = itemHeader.length;
      const declared =
        typeof rawLength === "number" && rawLength > 0 ? rawLength : null;
      let payloadText: string;
      if (typeof rawLength === "number" && rawLength === 0) {
        const save = offset;
        const line = nextLine();
        if (line === null) break;
        if (looksLikeItemHeader(line)) {
          offset = save;
          continue;
        }
        payloadText = line;
      } else if (declared === null) {
        const payloadLine = nextLine();
        if (payloadLine === null) break;
        payloadText = payloadLine;
      } else {
        const end = Math.min(offset + declared, bytes.length);
        const sliced = decoder.decode(bytes.subarray(offset, end));
        payloadText = sliced;
        let consumed = end;
        if (!isJson(sliced)) {
          const lineEnd = bytes.indexOf(0x0a, offset);
          const line = decoder.decode(
            bytes.subarray(offset, lineEnd === -1 ? bytes.length : lineEnd),
          );
          if (isJson(line)) {
            payloadText = line;
            consumed = lineEnd === -1 ? bytes.length : lineEnd + 1;
          }
        }
        offset = consumed;
        if (bytes[offset] === 0x0a) offset += 1;
      }
      let payload: unknown = null;
      try {
        payload = JSON.parse(payloadText);
      } catch {
        payload = payloadText;
      }
      items.push({ header: itemHeader, payload });
    }
    return { header, items };
  } catch {
    return null;
  }
}

export function parseStoredEnvelope(stored: {
  envelopeHeader: string;
  envelopeItems: string;
}): ParsedEnvelope | null {
  try {
    const header = JSON.parse(stored.envelopeHeader || "{}") as EnvelopeHeader;
    const items = JSON.parse(stored.envelopeItems);
    if (Array.isArray(items)) return { header, items: items as ParsedItem[] };
  } catch {}
  return null;
}

const ID_FIELDS: Partial<Record<string, string>> = {
  event: "event_id",
  transaction: "event_id",
  span: "span_id",
  check_in: "check_in_id",
};

// Bounded: the id keys the stored event and names its replay objects, and
// SDK ids are 32 hex characters (36 as a dashed uuid).
export const usableEventId = (id: unknown): id is string =>
  typeof id === "string" && id.length > 0 && id.length <= 64;

export function extractEventId(parsed: {
  header: EnvelopeHeader;
  items: ParsedItem[];
}): string {
  const headerId = parsed.header.event_id;
  if (usableEventId(headerId)) return headerId;
  for (const type of ["event", "transaction", "span", "check_in"]) {
    for (const item of parsed.items) {
      if (item.header.type !== type) continue;
      const id = (item.payload as Record<string, unknown> | null)?.[
        ID_FIELDS[type]!
      ];
      if (usableEventId(id)) return id;
    }
  }
  return crypto.randomUUID();
}

// A release is any SDK-sent string, so it is bounded and kept free of
// characters that would break the issue query language (`release:"…"`).
export function validRelease(value: unknown): string | null {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= 200 &&
    !/["\x00-\x1f]/.test(value)
    ? value
    : null;
}

export function extractRelease(parsed: { items: ParsedItem[] }): string | null {
  for (const item of parsed.items) {
    if (item.header.type !== "event" && item.header.type !== "transaction")
      continue;
    const release = validRelease(
      (item.payload as Record<string, unknown> | null)?.release,
    );
    if (release) return release;
  }
  return null;
}

function entryValue(entry: unknown): { value: number } | null {
  if (typeof entry === "number") return { value: entry };
  if (
    typeof entry === "string" &&
    entry.trim() !== "" &&
    Number.isFinite(Number(entry))
  ) {
    return { value: Number(entry) };
  }
  if (entry && typeof entry === "object" && "value" in entry)
    return entry as { value: number };
  return null;
}

function normalizedMeasurements(
  measurements: unknown,
): Record<string, { value: number }> | null {
  if (!measurements || typeof measurements !== "object") return null;
  const normalized: Record<string, { value: number }> = {};
  for (const [key, entry] of Object.entries(
    measurements as Record<string, unknown>,
  )) {
    const value = entryValue(entry);
    if (value !== null) normalized[key] = value;
  }
  return Object.keys(normalized).length > 0 ? normalized : null;
}

export function normalizeTransactionPayload(payload: unknown): unknown {
  if (!payload || typeof payload !== "object") return payload;
  const p = { ...(payload as Record<string, any>) };
  const trace = p.contexts?.trace;
  if (trace && typeof trace === "object") {
    if ("trace_id" in trace && !("trace_id" in p)) p.trace_id = trace.trace_id;
    if ("status" in trace && !("status" in p)) p.status = trace.status;
    if (
      "measurements" in trace &&
      trace.measurements !== undefined &&
      !("measurements" in p)
    ) {
      p.measurements = trace.measurements;
    }
    if (trace.data && typeof trace.data === "object") {
      const derived = normalizedMeasurements(
        Object.fromEntries(
          Object.entries(trace.data as Record<string, unknown>)
            .filter(
              ([key, value]) =>
                key.startsWith("sentry.measurement.") &&
                typeof value === "number",
            )
            .map(([key, value]) => [
              key.replace("sentry.measurement.", ""),
              value,
            ]),
        ),
      );
      if (derived && !("measurements" in p)) p.measurements = derived;
    }
  }
  const normalized = normalizedMeasurements(p.measurements);
  if (normalized) p.measurements = normalized;
  return p;
}
