import { describe, expect, it, spyOn } from "bun:test";
import { appDAO } from "db/dao/apps";
import { events, metrics, TOPICS } from "../nats";
import { api } from "../api";

const projectId = "0190f5a0-0000-7000-8000-000000000001";
const appId = "0190f5a0-0000-7000-8000-00000000000a";
const publicKey = "0".repeat(32);

/** A service app behind the key, with the NATS pushes captured. */
function sdkApp() {
  spyOn(appDAO, "findByPublicKey").mockResolvedValue({
    id: appId,
    projectId,
    platform: "service",
    publicKey,
    logConfig: null,
  });
  const pushed = spyOn(events, "push").mockReturnValue(undefined as never);
  spyOn(metrics, "push").mockReturnValue(undefined as never);
  return pushed;
}

const ingest = (path: string, body: string) =>
  api.handle(
    new Request(`http://unit/api/1/${path}?sentry_key=${publicKey}`, {
      method: "POST",
      body,
    }),
  );

describe("ingest input", () => {
  it("refuses a store body that is not a JSON object, and an envelope header that is not one (400)", async () => {
    const pushed = sdkApp();
    for (const body of ["null", "[1]", "5", '"x"', "not json"])
      expect((await ingest("store/", body)).status).toBe(400);
    for (const header of ["null", "[1]"])
      expect(
        (await ingest("envelope/", `${header}\n{"type":"event"}\n{}\n`)).status,
      ).toBe(400);
    expect(pushed).not.toHaveBeenCalled();
  });

  it("stores span items whose payload is null or holds null spans", async () => {
    sdkApp();
    for (const payload of ["null", '{"version":2,"items":[null]}'])
      expect(
        (
          await ingest(
            "envelope/",
            `{"event_id":"a"}\n{"type":"span"}\n${payload}\n`,
          )
        ).status,
      ).toBe(200);
  });

  it("replaces an event_id longer than 64 characters or not a string", async () => {
    const pushed = sdkApp();
    for (const id of [`"${"a".repeat(65)}"`, "5"]) {
      const response = await ingest(
        "envelope/",
        `{"event_id":${id}}\n{"type":"event"}\n{}\n`,
      );
      expect(response.status).toBe(200);
      const { id: stored } = (await response.json()) as { id: string };
      expect(stored).toMatch(/^[0-9a-f-]{36}$/);
      expect(pushed).toHaveBeenCalledWith(
        `${TOPICS.EVENTS}.${projectId}.${appId}`,
        expect.objectContaining({ id: stored }),
      );
    }
  });
});
