import { expect, it, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "https://app.test/" });
for (const [name, content] of [
  ["OIDC_ISSUER", "https://idp.test/application/o/app/"],
  ["OIDC_CLIENT_ID", "benemetrics"],
]) {
  const meta = document.createElement("meta");
  meta.setAttribute("data-oidc", "");
  meta.name = name!;
  meta.content = content!;
  document.head.append(meta);
}

const discovered: string[] = [];
mock.module("openid-client", () => ({
  None: () => undefined,
  allowInsecureRequests: () => {},
  discovery: async (issuer: URL) => {
    discovered.push(issuer.href);
    return {};
  },
}));

await import("@/lib/oidc");

it("discovers the issuer exactly as configured, keeping its trailing slash", () => {
  expect(discovered).toEqual(["https://idp.test/application/o/app/"]);
});
