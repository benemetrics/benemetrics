import { type as arktype } from "arktype";

export const platforms = ["frontend", "backend", "mobile", "service"] as const;
export type Platform = (typeof platforms)[number];
export const appPlatform = arktype.enumerated(...platforms);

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
