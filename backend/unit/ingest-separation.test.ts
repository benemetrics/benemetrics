import { expect, it } from "bun:test";
import { api } from "../api";
import { ingest } from "../ingest";

const request = (path: string, method = "GET") => new Request(`http://unit${path}`, { method });

it("serves /livez on the ingest app", async () => {
  expect((await ingest.handle(request("/livez"))).status).toBe(200);
});

it.each([
  ["/api/projects", "GET"],
  ["/api/apps/abc", "GET"],
  ["/api/admin/settings", "GET"],
])("the ingest app does not serve %s", async (path, method) => {
  const response = await ingest.handle(request(path, method));
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: "Not found" });
});

it.each([
  ["/api/1/envelope/", "POST"],
  ["/api/1/store/", "POST"],
  ["/api/1/logs", "POST"],
  ["/api/1/otlp/v1/traces", "POST"],
  ["/api/benemetrics/flags/track", "POST"],
  ["/api/0/organizations/o/chunk-upload/", "GET"],
  ["/ofrep/v1/evaluate/flags", "POST"],
  ["/ofrep/v1/events", "GET"],
])("the main API does not serve %s", async (path, method) => {
  const response = await api.handle(request(path, method));
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: "Not found" });
});
