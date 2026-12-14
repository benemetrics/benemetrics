/**
 * The constraint a Postgres error violated, if its SQLSTATE is `sqlstate`
 * ("23505" unique, "23503" foreign key); "unknown" when it names none. Bun
 * SQL puts the SQLSTATE in `errno` (its `code` is
 * ERR_POSTGRES_SERVER_ERROR) and the constraint's name in `constraint`.
 * Drizzle wraps the error, so the causes are walked.
 */
export function violatedConstraint(
  err: unknown,
  sqlstate: string,
): string | undefined {
  let current = err;
  for (let depth = 0; depth < 10; depth += 1) {
    if (typeof current !== "object" || current === null) return undefined;
    const { errno, constraint, cause } = current as {
      errno?: unknown;
      constraint?: unknown;
      cause?: unknown;
    };
    if (errno === sqlstate)
      return typeof constraint === "string" ? constraint : "unknown";
    current = cause;
  }
  return undefined;
}
