import { describe, expect, it, mock } from "bun:test";
import { violatedConstraint } from "db/pg-errors";

// As Bun SQL throws it: the SQLSTATE in `errno`, wrapped by Drizzle.
const violation = (errno: string, constraint?: string) => ({
  message: "Failed query",
  cause: { code: "ERR_POSTGRES_SERVER_ERROR", errno, constraint },
});

describe("violatedConstraint", () => {
  it("names the constraint of a matching violation, answers unknown for one that names none, and ignores other violations and anything but errors", () => {
    {
      expect(
        violatedConstraint(violation("23505", "apps_public_key_unique"), "23505"),
      ).toBe("apps_public_key_unique");
      expect(violatedConstraint(violation("23503", "fk"), "23503")).toBe("fk");
    }
    {
      mock.clearAllMocks();
      expect(violatedConstraint(violation("23503"), "23503")).toBe("unknown");
    }
    {
      mock.clearAllMocks();
      expect(
        violatedConstraint(violation("23503", "fk"), "23505"),
      ).toBeUndefined();
      expect(violatedConstraint(null, "23505")).toBeUndefined();
      expect(violatedConstraint("23505", "23505")).toBeUndefined();
    }
  });

  it("stops after ten causes", () => {
    let error: unknown = violation("23505", "deep");
    for (let depth = 0; depth < 10; depth += 1) error = { cause: error };
    expect(violatedConstraint(error, "23505")).toBeUndefined();
  });
});
