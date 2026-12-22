import { status } from "elysia";
import { type } from "arktype";

export const valid = <T>(
  schema: (data: unknown) => unknown,
  value: unknown,
  what: string,
) => {
  try {
    const checked = schema(value);
    if (checked instanceof type.errors)
      throw status(400, { error: `Invalid ${what}: ${checked.summary}` });
    return value as T;
  } catch (error) {
    throw error instanceof RangeError
      ? status(400, { error: "The payload is nested too deeply" })
      : error;
  }
};
