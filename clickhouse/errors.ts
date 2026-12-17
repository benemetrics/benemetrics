// The driver wraps socket failures, so the original error is inspected
// through the `cause` chain. Only connection-level errors are retryable;
// a syntax error or a schema mismatch is surfaced immediately.

export class ClickHouseUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClickHouseUnavailableError";
  }
}

export function isTransientChError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  if (
    typeof code === "string" &&
    [
      "ECONNRESET",
      "ECONNREFUSED",
      "EPIPE",
      "ETIMEDOUT",
      "EHOSTUNREACH",
      "ENETUNREACH",
      "EAI_AGAIN",
    ].includes(code)
  )
    return true;

  const cause = (err as { cause?: unknown } | null)?.cause;
  if (cause !== undefined && cause !== err) {
    if (isTransientChError(cause)) return true;
  }

  return /socket hang up|connection reset|socket closed|fetch failed/i.test(
    err instanceof Error ? err.message : String(err),
  );
}

export function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export class UserSqlError extends Error {}
