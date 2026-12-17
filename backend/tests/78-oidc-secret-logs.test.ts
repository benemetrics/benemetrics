import { expect, spyOn, test } from "bun:test";
import { verifyWithIdP } from "../auth";
import { oidcProvider } from "../../e2e/oidc-provider";

test("rejecting an invalid token does not log its claims", async () => {
  const token = await oidcProvider.sign({ audience: "wrong-audience", claims: { privateClaim: "private-token-data" } });
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    expect(await verifyWithIdP(token)).toBeNull();
    expect(log).not.toHaveBeenCalled();
  } finally {
    log.mockRestore();
  }
});
