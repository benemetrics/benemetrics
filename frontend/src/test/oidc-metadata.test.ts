import { expect, it, mock } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "https://app.test/" });
const metadata = { issuer: "https://idp.test/application/o/app/", token_endpoint: "https://idp.test/token" };
for (const [name, content] of [
  ["OIDC_CLIENT_ID", "benemetrics"],
  ["OIDC_METADATA", JSON.stringify(metadata)],
  ["OIDC_ALLOW_INSECURE_HTTP", "true"],
]) {
  const meta = document.createElement("meta");
  meta.setAttribute("data-oidc", "");
  meta.name = name!;
  meta.content = content!;
  document.head.append(meta);
}

const configured: unknown[][] = [];
const insecure: unknown[] = [];
const discovered: unknown[] = [];
mock.module("openid-client", () => ({
  None: () => undefined,
  allowInsecureRequests: (configuration: unknown) => insecure.push(configuration),
  discovery: async (...args: unknown[]) => discovered.push(args),
  Configuration: class {
    constructor(...args: unknown[]) {
      configured.push(args);
    }
  },
}));

await import("@/lib/oidc");

it("builds the provider configuration from the metadata in the page, without discovery", () => {
  expect(discovered).toEqual([]);
  expect(configured).toHaveLength(1);
  expect(configured[0]!.slice(0, 2)).toEqual([metadata, "benemetrics"]);
});

it("allows plain http only when configured", () => {
  expect(insecure).toHaveLength(1);
});
