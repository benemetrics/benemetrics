import { expect, it } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

const at = async (url: string) => {
  if (GlobalRegistrator.isRegistered) await GlobalRegistrator.unregister();
  GlobalRegistrator.register({ url });
};

await at("https://benemetrics.example.com/");
const { appDsn, appOtlpUrl, ingestOrigin } = await import("@/lib/api");

const key = "abc123";

it("builds the DSN on the ingest subdomain of the current host", () => {
  expect(appDsn({ publicKey: key })).toBe(`https://${key}@ingest.benemetrics.example.com/1`);
});

it("keeps the port of the current host", async () => {
  await at("http://localhost:31337/");
  expect(appDsn({ publicKey: key })).toBe(`http://${key}@ingest.localhost:31337/1`);
});

it("builds the OTLP URLs and the ingest origin on the ingest subdomain", async () => {
  await at("https://benemetrics.example.com/");
  expect(ingestOrigin()).toBe("https://ingest.benemetrics.example.com");
  expect(appOtlpUrl({ publicKey: key }, "traces")).toBe(
    `https://ingest.benemetrics.example.com/api/1/otlp/v1/traces?sentry_key=${key}`,
  );
});
