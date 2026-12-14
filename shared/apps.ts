import { type as arktype } from "arktype";

export const platforms = ["frontend", "backend", "mobile", "service"] as const;
export type Platform = (typeof platforms)[number];
export const appPlatform = arktype.enumerated(...platforms);

export const originOf = (value: string) => {
  if (!URL.canParse(value)) return null;
  const { protocol, origin } = new URL(value);
  return protocol === "http:" || protocol === "https:" ? origin : null;
};

export const allowedOriginsSchema = arktype("string")
  .narrow(
    (value, ctx) =>
      originOf(value) === value ||
      ctx.mustBe("a web origin as a browser sends it, such as https://example.com"),
  )
  .array()
  .atMostLength(50);

export const logConfigSchema = arktype({
  format: "'json' | 'logfmt' | 'regex'",
  regex: "string",
  mappings: arktype({
    target: "string",
    kind: "'field' | 'constant' | 'expression'",
    "source?": "string",
    "value?": "string",
    "coerce?":
      "'none' | 'level' | 'timestamp' | 'number' | 'boolean' | 'lowercase'",
  })
    .array()
    .atMostLength(100),
  unmapped: "'preserve' | 'drop'",
  version: "number.integer > 0",
});

export const scrapeConfigSchema = arktype({
  url: /^https?:\/\/[^/?#\s]+/,
  frequency: "60 <= number.integer <= 3600",
  prefixes: arktype("string[]").atMostLength(100),
});

export type LogConfig = typeof logConfigSchema.infer;
export type ScrapeConfig = typeof scrapeConfigSchema.infer;
