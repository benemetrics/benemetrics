import { expect } from "bun:test";

function assertResponse(error: unknown, code: number, message?: string): void {
  expect(error).toMatchObject({
    status: code,
    ...(message
      ? { response: { error: expect.stringContaining(message) } }
      : {}),
  });
}

export function expectHttpError(
  fn: () => unknown,
  code: number,
  message?: string,
): void {
  try {
    fn();
  } catch (error) {
    assertResponse(error, code, message);
    return;
  }
  throw new Error("Expected an HTTP error");
}

export async function expectHttpErrorAsync(
  promise: Promise<unknown>,
  code: number,
  message?: string,
): Promise<void> {
  try {
    await promise;
  } catch (error) {
    assertResponse(error, code, message);
    return;
  }
  throw new Error("Expected an HTTP error");
}
