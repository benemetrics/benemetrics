import {
  afterEach, beforeEach, describe, expect,
  it,
} from "bun:test";
import { openSecret, sealSecret } from "../secret-box";

const key = Buffer.alloc(32, 7).toString("base64");

beforeEach(() => {
  process.env.SECRETS_ENCRYPTION_KEY = key;
});

afterEach(() => {
  delete process.env.SECRETS_ENCRYPTION_KEY;
});

describe("secret box", () => {
  it("opens what it sealed, and never stores the text", () => {
    const sealed = sealSecret("lin_api_abc");
    expect(sealed).not.toContain("lin_api_abc");
    expect(openSecret(sealed)).toBe("lin_api_abc");
  });

  it("seals the same text differently every time", () => {
    expect(sealSecret("same")).not.toBe(sealSecret("same"));
  });

  it("refuses a changed value or another key", () => {
    const sealed = sealSecret("lin_api_abc");
    const [version, iv, tag, data] = sealed.split(":");
    const flipped = Buffer.from(data!, "base64");
    flipped[0] = flipped[0]! ^ 1;
    expect(() => openSecret([version, iv, tag, flipped.toString("base64")].join(":"))).toThrow();

    process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString("base64");
    expect(() => openSecret(sealed)).toThrow();
  });

  it("needs a 32-byte key", () => {
    delete process.env.SECRETS_ENCRYPTION_KEY;
    expect(() => sealSecret("x")).toThrow("SECRETS_ENCRYPTION_KEY");
    process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(16).toString("base64");
    expect(() => sealSecret("x")).toThrow("SECRETS_ENCRYPTION_KEY");
  });
});
