import { type as arktype } from "arktype";
import { originOf, platforms } from "./origin";
import { validRepoBranch, validRepoUrl } from "./repo";

export type { Platform } from "./origin";

export const appPlatform = arktype.enumerated(...platforms);

export const allowedOriginsSchema = arktype("string")
  .narrow(
    (value, ctx) =>
      originOf(value) === value ||
      ctx.mustBe("a web origin as a browser sends it, such as https://example.com"),
  )
  .array()
  .atMostLength(50);

export const repoUrlSchema = arktype("string").narrow(
  (value, ctx) => validRepoUrl(value) || ctx.mustBe("an https://host/owner/repo URL"),
);

export const repoBranchSchema = arktype("string").narrow(
  (value, ctx) =>
    validRepoBranch(value) ||
    ctx.mustBe("a branch name of up to 255 characters, without spaces or .."),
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
    .atMostLength(100),
  unmapped: "'preserve' | 'drop'",
  version: "number.integer > 0",
});

export const aiConfigSchema = arktype({
  contentMode: "'off' | 'redacted' | 'full'",
  redactions: arktype("string <= 256").array().atMostLength(50),
  prices: arktype({
    model: "1 <= string <= 200",
    inputPerMTok: "number >= 0",
    outputPerMTok: "number >= 0",
  })
    .array()
    .atMostLength(200),
});

export type AiConfig = typeof aiConfigSchema.infer;
export type LogConfig = typeof logConfigSchema.infer;
