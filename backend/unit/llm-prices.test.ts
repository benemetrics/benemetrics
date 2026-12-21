import { describe, expect, it } from "bun:test";
import { builtinPrice } from "../domain/llm-prices";

describe("builtinPrice", () => {
  it("prices a model by its provider and its exact name", () => {
    expect(builtinPrice("openai", "gpt-4o")).toEqual({
      inputPerMTok: 2.5,
      outputPerMTok: 10,
    });
  });

  it("falls back to the longest listed prefix of a dated model", () => {
    expect(builtinPrice("openai", "gpt-4o-mini-2099-01-01")).toEqual(
      builtinPrice("openai", "gpt-4o-mini")!,
    );
  });

  it("does not price a different variant by a shorter model's price", () => {
    expect(builtinPrice("openai", "gpt-4o-audio-preview-x")).toBeUndefined();
    expect(builtinPrice("openai", "gpt-4o-2099-01-01")).toEqual(builtinPrice("openai", "gpt-4o")!);
    expect(builtinPrice("openai", "gpt-4o-latest")).toEqual(builtinPrice("openai", "gpt-4o")!);
  });

  it("reads the older GenAI system names of Gemini and xAI", () => {
    expect(builtinPrice("gemini", "gemini-2.5-flash")).toEqual(
      builtinPrice("gcp.gemini", "gemini-2.5-flash")!,
    );
    expect(builtinPrice("xai", "grok-4.3")).toEqual(builtinPrice("x_ai", "grok-4.3"));
  });

  it("prices the same model name per provider", () => {
    expect(builtinPrice("anthropic", "claude-sonnet-4-6")).toBeDefined();
    expect(builtinPrice("openai", "claude-sonnet-4-6")).toBeUndefined();
  });

  it("reads the OpenTelemetry provider names for Gemini", () => {
    expect(builtinPrice("gcp.gemini", "gemini-2.5-flash")).toBeDefined();
  });

  it("is undefined for an unknown provider or model, never zero", () => {
    expect(builtinPrice("my-gateway", "gpt-4o")).toBeUndefined();
    expect(builtinPrice("openai", "no-such-model")).toBeUndefined();
    expect(builtinPrice("", "gpt-4o")).toBeUndefined();
  });
});
