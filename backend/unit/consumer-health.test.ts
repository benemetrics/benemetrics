import {
  afterEach, describe, expect, it,
  spyOn, mock,
} from "bun:test";
import { nats, natsStream } from "../nats";
import { healthResponse, startConsumers, stopConsumers } from "../consumer";
import { STREAM_CONSUMERS } from "../stream-consumers";
import * as tracking from "../issues/tracking";

const idle = {
  close: async () => {},
  [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => {}) }),
};
const status = (path: string) => healthResponse(path).status;
const streams = natsStream as unknown as {
  consumers: { get?: unknown };
};

afterEach(async () => {
  await stopConsumers();
  delete streams.consumers.get;
});

describe("consumer health", () => {
  it("is alive while the NATS connection is open", () => {
    const isClosed = spyOn(nats, "isClosed");
    isClosed.mockReturnValue(false);
    expect(status("/livez")).toBe(200);
    isClosed.mockReturnValue(true);
    expect(status("/livez")).toBe(503);
  });

  it("is ready only once every job is attached to its consumer", async () => {
    spyOn(nats, "isClosed").mockReturnValue(false);
    spyOn(console, "error").mockImplementation(() => {});
    expect(status("/readyz")).toBe(503);

    streams.consumers.get = async () => ({ consume: async () => idle });
    startConsumers();
    await Bun.sleep(20);
    expect(status("/readyz")).toBe(200);
  });

  it("attaches again when a pull loop ends without an error and does not keep the subscriptions that ended", async () => {
    {
      spyOn(nats, "isClosed").mockReturnValue(false);
      spyOn(console, "error").mockImplementation(() => {});

      let attaches = 0;
      const ending = {
        close: async () => {},
        [Symbol.asyncIterator]: () => ({
          next: async () => ({ done: true as const, value: undefined }),
        }),
      };
      streams.consumers.get = async () => ({
        consume: async () => (++attaches <= 2 ? ending : idle),
      });
      startConsumers();
      await Bun.sleep(1300);
      expect(attaches).toBeGreaterThan(2);
      expect(status("/readyz")).toBe(200);
    }
    {
      mock.clearAllMocks();
      spyOn(nats, "isClosed").mockReturnValue(false);
      spyOn(console, "error").mockImplementation(() => {});

      let closed = 0;
      const ending = {
        close: async () => void closed++,
        [Symbol.asyncIterator]: () => ({
          next: async () => ({ done: true as const, value: undefined }),
        }),
      };
      let attaches = 0;
      streams.consumers.get = async () => ({
        consume: async () => (++attaches <= 2 ? ending : idle),
      });
      startConsumers();
      await Bun.sleep(700);
      expect(attaches).toBeGreaterThan(2);
      await stopConsumers();
      expect(closed).toBe(0);
    }
  });

  it("is not ready while a consumer is unavailable or without a NATS connection", async () => {
    {
      spyOn(nats, "isClosed").mockReturnValue(false);
      spyOn(console, "error").mockImplementation(() => {});

      streams.consumers.get = async () => {
        throw new Error("consumer not found");
      };
      startConsumers();
      await Bun.sleep(20);
      expect(status("/readyz")).toBe(503);
    }
    {
      mock.clearAllMocks();
      spyOn(nats, "isClosed").mockReturnValue(true);

      streams.consumers.get = async () => ({ consume: async () => idle });
      startConsumers();
      await Bun.sleep(20);
      expect(status("/readyz")).toBe(503);
    }
  });

  it("handles the next message while one is still being handled", async () => {
    spyOn(nats, "isClosed").mockReturnValue(false);
    const release = Promise.withResolvers<void>();
    const apply = spyOn(tracking, "applyIngestedEvent").mockReturnValue(release.promise);
    const event = {
      string: () => JSON.stringify({ appId: "a", projectId: "p", receivedAt: "t", issueEvents: "[]" }),
      ack: () => {},
    };
    const feed = (async function* () {
      yield event;
      yield event;
      await new Promise<never>(() => {});
    })();
    streams.consumers.get = async (_stream: string, name: string) => ({
      consume: async () =>
        name === STREAM_CONSUMERS.events
          ? { close: async () => {}, [Symbol.asyncIterator]: () => feed }
          : idle,
    });
    startConsumers();
    await Bun.sleep(20);
    expect(apply).toHaveBeenCalledTimes(2);
    release.resolve();
  });

  it("answers nothing else", () => {
    expect(status("/")).toBe(404);
  });
});
