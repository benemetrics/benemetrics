import { type } from "arktype";

export const scoreBody = type({
  traceId: "1 <= string <= 64",
  spanId: "1 <= string <= 64",
  name: "1 <= string <= 64",
  value: type("number | boolean | 1 <= string <= 64").narrow(
    (value) => typeof value !== "number" || Number.isFinite(value),
  ),
  "comment?": "string <= 2000",
  "source?": "'user' | 'code' | 'judge'",
});

export const scoreRow = (
  body: Omit<typeof scoreBody.infer, "source">,
  source: string,
  context: { projectId: string; appId: string; receivedAt: string },
) => ({
  ...context,
  traceId: body.traceId,
  spanId: body.spanId,
  name: body.name,
  source,
  value:
    typeof body.value === "number"
      ? body.value
      : typeof body.value === "boolean"
        ? Number(body.value)
        : null,
  label: typeof body.value === "number" ? "" : String(body.value),
  comment: body.comment ?? "",
});
