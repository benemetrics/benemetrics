import { expect, it, mock, spyOn } from "bun:test";
import { alertChannelDAO } from "db/dao/alerts/channels";
import { notifiers } from "../alert-channels";
import { handleNotification } from "../consumer";
import type { JsMsg } from "@nats-io/jetstream";

it("retries a failed delivery without logging credentials from the error", async () => {
  spyOn(alertChannelDAO, "findById").mockResolvedValue({
    id: "channel", name: "ops", type: "webhook", projectId: "project",
    updatedAt: "2026-01-01T00:00:00.000Z", config: { url: "https://example.test/private-token" }, secretsConfigured: [],
  });
  spyOn(notifiers, "webhook").mockRejectedValue(new Error("failed https://example.test/private-token"));
  const log = spyOn(console, "error").mockReturnValue();
  const nak = mock(() => {});
  const message = {
    data: new Uint8Array([1]), info: { deliveryCount: 1 },
    json: () => ({ channel: { id: "channel" }, notification: {} }),
    ack: mock(() => {}), nak,
  } as unknown as JsMsg;
  await handleNotification(message);
  expect(nak).toHaveBeenCalled();
  expect(JSON.stringify(log.mock.calls)).not.toContain("private-token");
});

it("retries malformed notifications instead of acking them, without logging their contents", async () => {
  const log = spyOn(console, "error").mockReturnValue();
  const ack = mock(() => {});
  const nak = mock(() => {});
  const message = {
    data: new Uint8Array([1]),
    info: { deliveryCount: 1 },
    json: () => { throw new Error("invalid payload containing private-token"); },
    ack,
    nak,
  } as unknown as JsMsg;
  await handleNotification(message);
  expect(ack).not.toHaveBeenCalled();
  expect(nak).toHaveBeenCalled();
  expect(JSON.stringify(log.mock.calls)).not.toContain("private-token");
});
