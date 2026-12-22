import { status } from "elysia";
import { type } from "arktype";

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
