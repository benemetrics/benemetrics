import { expect, it, mock, spyOn } from "bun:test";
import { handleEvents } from "../consumer";
import * as tracking from "../issues/tracking";
import type { JsMsg } from "@nats-io/jetstream";

const line = (id: string, issueEvents?: string) =>
  JSON.stringify({
    appId: id,
    projectId: "project",
    receivedAt: "2026-12-15T00:00:00.000Z",
    ...(issueEvents && { issueEvents }),
  });
const messageOf = (...lines: string[]) => {
  const ack = mock(() => {});
  return {
    message: { string: () => lines.join("\n"), ack } as unknown as JsMsg,
    ack,
  };
};

it("applies the lines that parse but never acks a message with one that does not, and logs without its contents", async () => {
  const apply = spyOn(tracking, "applyIngestedEvent").mockResolvedValue();
  const log = spyOn(console, "error").mockReturnValue();
  const { message, ack } = messageOf(
    "{private-token",
    line("a", "[private-token"),
    line("b", "[]"),
  );

  await handleEvents(message);

  expect(apply).toHaveBeenCalledTimes(1);
  expect(apply.mock.calls[0]![0]).toBe("b");
  expect(ack).not.toHaveBeenCalled();
  expect(log).toHaveBeenCalledWith(
    "[consumer] Unparsable event, its message stays unacked",
  );
  expect(JSON.stringify(log.mock.calls)).not.toContain("private-token");
});

it("leaves the message unacked when applying an event fails, so it is redelivered, and acks one whose lines all parse", async () => {
  {
    spyOn(tracking, "applyIngestedEvent").mockRejectedValue(new Error("db down"));
    spyOn(console, "error").mockReturnValue();
    const { message, ack } = messageOf(line("a", "[]"));

    await handleEvents(message);

    expect(ack).not.toHaveBeenCalled();
  }
  {
    mock.clearAllMocks();
    spyOn(tracking, "applyIngestedEvent").mockResolvedValue();
    const { message, ack } = messageOf(line("a", "[]"), line("b"));

    await handleEvents(message);

    expect(ack).toHaveBeenCalled();
  }
});
