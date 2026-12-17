import { expect, it, mock, spyOn } from "bun:test";
import { alertChannelDAO } from "db/dao/alerts/channels";
import { notifiers } from "../alert-channels";
import { handleNotification } from "../consumer";
import type { JsMsg } from "@nats-io/jetstream";

it("retries a failed delivery without logging credentials from the error", async () => {
  spyOn(alertChannelDAO, "findById").mockResolvedValue({
    id: "channel", name: "ops", type: "webhook", projectId: "project",
    connectionId: "connection", updatedAt: "2026-01-01T00:00:00.000Z", config: { url: "https://example.test/private-token" },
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

const queued = (ack = mock(() => {}), nak = mock(() => {})) =>
  ({
    data: new Uint8Array([1]), info: { deliveryCount: 1 },
    json: () => ({ channel: { id: "channel" }, notification: {} }),
    ack, nak,
  }) as unknown as JsMsg;

it("delivers the connection's current credentials to a queued notification", async () => {
  const find = spyOn(alertChannelDAO, "findById");
  const send = spyOn(notifiers, "webhook").mockResolvedValue();
  const channel = { id: "channel", name: "ops", type: "webhook" as const, projectId: "project", connectionId: "connection", updatedAt: "2026-01-01T00:00:00.000Z" };
  const ack = mock(() => {});

  find.mockResolvedValue({ ...channel, config: { url: "https://old.test/hook" } });
  await handleNotification(queued());
  find.mockResolvedValue({ ...channel, config: { url: "https://rotated.test/hook" } });
  await handleNotification(queued(ack));

  expect(send.mock.calls.map(([, config]) => config)).toEqual([{ url: "https://old.test/hook" }, { url: "https://rotated.test/hook" }]);
  expect(ack).toHaveBeenCalled();
});

it("retries a channel with no connection, logging only its id", async () => {
  spyOn(alertChannelDAO, "findById").mockResolvedValue({
    id: "channel", name: "ops", type: "webhook", projectId: "project", connectionId: null,
    updatedAt: "2026-01-01T00:00:00.000Z", config: {},
  });
  const log = spyOn(console, "error").mockReturnValue();
  const nak = mock(() => {});

  await handleNotification(queued(undefined, nak));

  expect(nak).toHaveBeenCalled();
  expect(JSON.stringify(log.mock.calls)).toContain("channel");
});
