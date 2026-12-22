import type {
  OtlpAnyValue,
  OtlpExportTraceServiceRequest,
  OtlpKeyValue,
  OtlpSpan,
  OtlpSpanEvent,
} from "./otlp";

type Value = bigint | Uint8Array;

function* fields(buf: Uint8Array): Generator<[number, Value]> {
  let at = 0;
  const need = (count: number) => {
    if (at + count > buf.length) throw new Error("Truncated protobuf message");
  };
  const varint = () => {
    let out = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      need(1);
      const byte = buf[at++]!;
      out |= BigInt(byte & 0x7f) << shift;
      if (!(byte & 0x80)) return out;
    }
    throw new Error("Invalid protobuf varint");
  };
  while (at < buf.length) {
    const key = Number(varint());
    const field = key >>> 3;
    const wire = key & 7;
    if (wire === 0) yield [field, varint()];
    else if (wire === 1) {
      need(8);
      yield [field, Buffer.from(buf.subarray(at, at + 8)).readBigUInt64LE()];
      at += 8;
    } else if (wire === 2) {
      const size = Number(varint());
      need(size);
      yield [field, buf.subarray(at, at + size)];
      at += size;
    } else if (wire === 5) {
      need(4);
      at += 4;
    } else throw new Error("Unsupported protobuf wire type");
  }
}

const bin = (value: Value) => {
  if (typeof value === "bigint") throw new Error("Unexpected protobuf varint");
  return value;
};
const text = (value: Value) => new TextDecoder().decode(bin(value));
const hex = (value: Value) => Buffer.from(bin(value)).toString("hex");
const asDouble = (value: Value) =>
  Buffer.from(new BigUint64Array([value as bigint]).buffer).readDoubleLE();

function anyValue(buf: Uint8Array): OtlpAnyValue {
  for (const [field, value] of fields(buf)) {
    if (field === 1) return { stringValue: text(value) };
    if (field === 2) return { boolValue: value !== 0n };
    if (field === 3)
      return { intValue: String(BigInt.asIntN(64, value as bigint)) };
    if (field === 4) return { doubleValue: asDouble(value) };
    if (field === 5)
      return {
        arrayValue: {
          values: [...fields(bin(value))]
            .filter(([n]) => n === 1)
            .map(([, item]) => anyValue(bin(item))),
        },
      };
    if (field === 6)
      return {
        kvlistValue: {
          values: [...fields(bin(value))]
            .filter(([n]) => n === 1)
            .map(([, entry]) => keyValue(bin(entry))),
        },
      };
  }
  return {};
}

function keyValue(buf: Uint8Array): OtlpKeyValue {
  const out: OtlpKeyValue = {};
  for (const [field, value] of fields(buf)) {
    if (field === 1) out.key = text(value);
    else if (field === 2) out.value = anyValue(bin(value));
  }
  return out;
}

const attributes = (buf: Uint8Array, field = 1) =>
  [...fields(buf)]
    .filter(([n]) => n === field)
    .map(([, entry]) => keyValue(bin(entry)));

function spanEvent(buf: Uint8Array): OtlpSpanEvent {
  const out: OtlpSpanEvent = { attributes: [] };
  for (const [field, value] of fields(buf)) {
    if (field === 1) out.timeUnixNano = String(value);
    else if (field === 2) out.name = text(value);
    else if (field === 3) out.attributes!.push(keyValue(bin(value)));
  }
  return out;
}

function span(buf: Uint8Array): OtlpSpan {
  const out: OtlpSpan = { attributes: [], events: [] };
  for (const [field, value] of fields(buf)) {
    if (field === 1) out.traceId = hex(value);
    else if (field === 2) out.spanId = hex(value);
    else if (field === 4) out.parentSpanId = hex(value);
    else if (field === 5) out.name = text(value);
    else if (field === 6) out.kind = Number(value);
    else if (field === 7) out.startTimeUnixNano = String(value);
    else if (field === 8) out.endTimeUnixNano = String(value);
    else if (field === 9) out.attributes!.push(keyValue(bin(value)));
    else if (field === 11) out.events!.push(spanEvent(bin(value)));
    else if (field === 15) {
      out.status = {};
      for (const [n, item] of fields(bin(value))) {
        if (n === 2) out.status.message = text(item);
        else if (n === 3) out.status.code = Number(item);
      }
    }
  }
  return out;
}

function scopeSpans(buf: Uint8Array, budget: { left: number }) {
  const out: NonNullable<
    NonNullable<
      OtlpExportTraceServiceRequest["resourceSpans"]
    >[number]["scopeSpans"]
  >[number] = { spans: [] };
  for (const [field, value] of fields(buf)) {
    if (field === 1) {
      out.scope = {};
      for (const [n, item] of fields(bin(value))) {
        if (n === 1) out.scope.name = text(item);
        else if (n === 2) out.scope.version = text(item);
      }
    } else if (field === 2) {
      if (--budget.left < 0) throw new RangeError("Too many spans");
      out.spans!.push(span(bin(value)));
    }
  }
  return out;
}

export function decodeTraceRequest(
  buf: Uint8Array,
  maxSpans = Infinity,
): OtlpExportTraceServiceRequest {
  const budget = { left: maxSpans };
  const resourceSpans: NonNullable<
    OtlpExportTraceServiceRequest["resourceSpans"]
  > = [];
  for (const [field, value] of fields(buf)) {
    if (field !== 1) continue;
    const entry: (typeof resourceSpans)[number] = { scopeSpans: [] };
    for (const [n, item] of fields(bin(value))) {
      if (n === 1) entry.resource = { attributes: attributes(bin(item)) };
      else if (n === 2) entry.scopeSpans!.push(scopeSpans(bin(item), budget));
    }
    resourceSpans.push(entry);
  }
  return { resourceSpans };
}
