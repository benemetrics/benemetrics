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

const ID_FIELDS: Partial<Record<string, string>> = {
  event: "event_id",
  transaction: "event_id",
  span: "span_id",
  check_in: "check_in_id",
};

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

export const stringTags = (tags: unknown): Record<string, string> =>
  Object.fromEntries(
    Object.entries(
      tags && typeof tags === "object" && !Array.isArray(tags) ? tags : {},
    )
      .filter(([, value]) => ["string", "number", "boolean"].includes(typeof value))
      .map(([key, value]) => [key, String(value)]),
  );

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
