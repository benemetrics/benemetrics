import { status } from "elysia";
import { type } from "arktype";

/**
 * The value as received, or why it does not match the schema. The schema's own
 * output is a copy without the keys it does not declare, so it is not stored.
 */
export const valid = <T>(schema: (data: unknown) => unknown, value: unknown) => {
  try {
    const checked = schema(value);
    return checked instanceof type.errors ? checked : (value as T);
  } catch (error) {
    if (error instanceof RangeError)
      throw status(400, { error: "The payload is nested too deeply" });
    throw error;
  }
};
