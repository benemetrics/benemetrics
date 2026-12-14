import { expect, spyOn, test } from "bun:test";
import { verifyWithIdP } from "../auth";
import { oidcProvider } from "../../e2e/oidc-provider";

test("an unreachable identity provider is logged, without the token", async () => {
  const token = await oidcProvider.sign({ claims: { privateClaim: "private-token-data" } });
  const fetch = spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("fetch failed"));
  const error = spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(await verifyWithIdP(token)).toBeNull();
    expect(error).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(error.mock.calls);
    expect(logged).toContain("[auth]");
    expect(logged).toContain("TypeError");
    expect(logged).not.toContain("private-token-data");
    expect(logged).not.toContain(token);
  } finally {
    fetch.mockRestore();
    error.mockRestore();
  }
});

test("a token that is merely invalid is not logged as an outage", async () => {
  const token = await oidcProvider.sign({ audience: "wrong-audience" });
  const error = spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(await verifyWithIdP(token)).toBeNull();
    expect(error).not.toHaveBeenCalled();
  } finally {
    error.mockRestore();
  }
});
