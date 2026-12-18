const bytes = (...parts: Uint8Array[]) => Buffer.concat(parts);

export const varint = (value: bigint): Uint8Array => {
  let rest = BigInt.asUintN(64, value);
  const out: number[] = [];
  while (rest > 0x7fn) {
    out.push(Number(rest & 0x7fn) | 0x80);
    rest >>= 7n;
  }
  out.push(Number(rest));
  return Uint8Array.from(out);
};

const tag = (field: number, wire: number) =>
  varint(BigInt((field << 3) | wire));

export const num = (field: number, value: bigint | number) =>
  bytes(tag(field, 0), varint(BigInt(value)));

export const len = (field: number, payload: Uint8Array | string) => {
  const body =
    typeof payload === "string" ? new TextEncoder().encode(payload) : payload;
  return bytes(tag(field, 2), varint(BigInt(body.length)), body);
};

export const fixed64 = (field: number, value: bigint) => {
  const out = Buffer.alloc(8);
  out.writeBigUInt64LE(value);
  return bytes(tag(field, 1), out);
};

export const double = (field: number, value: number) => {
  const out = Buffer.alloc(8);
  out.writeDoubleLE(value);
  return bytes(tag(field, 1), out);
};

export const keyValue = (key: string, value: Uint8Array) =>
  bytes(len(1, key), len(2, value));

export const stringValue = (value: string) => len(1, value);
export const boolValue = (value: boolean) => num(2, value ? 1 : 0);
export const intValue = (value: bigint | number) => num(3, value);
export const doubleValue = (value: number) => double(4, value);
export const arrayValue = (...values: Uint8Array[]) =>
  len(5, bytes(...values.map((value) => len(1, value))));
export const kvlistValue = (...entries: Uint8Array[]) =>
  len(6, bytes(...entries.map((entry) => len(1, entry))));
