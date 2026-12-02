import { type as arktype } from "arktype";

export const appPlatform = arktype(
  "'frontend' | 'backend' | 'mobile' | 'service'",
);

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
    // The UI writes one mapping per event field; the cap only stops a
    // runaway request from becoming every log line's pipeline.
    .atMostLength(100),
  unmapped: "'preserve' | 'drop'",
  version: "number.integer > 0",
});

export const scrapeConfigSchema = arktype({
  url: /^https?:\/\/[^/?#\s]+/,
  frequency: "60 <= number.integer <= 3600",
  // Every scraped sample is checked against each prefix.
  prefixes: arktype("string[]").atMostLength(100),
});

export type LogConfig = typeof logConfigSchema.infer;
export type ScrapeConfig = typeof scrapeConfigSchema.infer;
