/**
 * The admin notification DLQ routes over a stub JetStream: the paging, the
 * advisory-to-original resolution and its fallbacks, and the input checks.
 * The real streams are integration tested (backend/tests/50).
 */
import { describe, expect, it, mock, spyOn } from "bun:test";
import { manager, natsStream, STREAMS, TOPICS } from "../nats";
import { call, signIn } from "./helpers";

const admin = () => signIn({ groups: ["admin"] });
const advisory = (seq: number) => ({
  seq,
  time: "2026-12-09T10:00:00.000Z",
  json: () => ({ stream_seq: 100 + seq, deliveries: 5 }),
});
const delivery = {
  notification: { title: "Down" },
  channel: { id: "c", name: "ops", type: "webhook" },
};

/** The DLQ holds `seqs`; the queue still holds the originals of `kept`. */
function streams(seqs: number[], kept: number[]) {
  const deleted: [string, number][] = [];
  const stream = (name: string, messages: Map<number, unknown>) => ({
    getMessage: async ({ seq }: { seq: number }) =>
      messages.get(seq) ?? Promise.reject(new Error("no message")),
    deleteMessage: async (seq: number) => void deleted.push([name, seq]),
  });
  const dlq = stream(STREAMS.DLQ, new Map(seqs.map((s) => [s, advisory(s)])));
  const queue = stream(
    STREAMS.QUEUE,
    new Map(
      kept.map((s) => [
        100 + s,
        {
          seq: 100 + s,
          data: new TextEncoder().encode(JSON.stringify(delivery)),
          json: () => delivery,
        },
      ]),
    ),
  );
  spyOn(manager.streams, "get").mockImplementation((async (name: string) =>
    name === STREAMS.DLQ ? dlq : queue) as never);
  spyOn(natsStream.streams, "get").mockResolvedValue({
    info: async () => ({
      state: { messages: seqs.length, last_seq: Math.max(0, ...seqs) },
    }),
  } as never);
  const getBatch = spyOn(manager.direct, "getBatch").mockImplementation((async (
    _stream: string,
    { seq, batch }: { seq: number; batch: number },
  ) =>
    seqs
      .filter((s) => s >= seq)
      .slice(0, batch)
      .map(advisory)) as never);
  return { deleted, getBatch };
}

describe("notification DLQ list", () => {
  it("pages below the cursor, newest first, and marks an original that is gone", async () => {
    admin();
    const { getBatch } = streams([6, 7, 8, 9, 10], [7]);

    const response = await call(
      "GET",
      "/api/notifications/dlq?limit=3&cursor=9",
    );

    expect(getBatch).toHaveBeenCalledWith(STREAMS.DLQ, { seq: 6, batch: 3 });
    expect(await response.json()).toEqual([
      {
        seq: 8,
        notification: null,
        channel: null,
        attempts: 5,
        error: "original delivery unavailable",
        failedAt: "2026-12-09T10:00:00.000Z",
      },
      {
        seq: 7,
        ...delivery,
        attempts: 5,
        error: "max deliveries exceeded",
        failedAt: "2026-12-09T10:00:00.000Z",
      },
      expect.objectContaining({ seq: 6 }),
    ]);
  });

  it("starts from the newest entry without a cursor", async () => {
    admin();
    const { getBatch } = streams([1, 2, 3], []);
    await call("GET", "/api/notifications/dlq");
    expect(getBatch).toHaveBeenCalledWith(STREAMS.DLQ, { seq: 1, batch: 20 });
  });

  it("answers an empty page for a missing or empty DLQ", async () => {
    admin();
    const get = spyOn(natsStream.streams, "get").mockRejectedValue(
      new Error("stream not found"),
    );
    expect(await (await call("GET", "/api/notifications/dlq")).json()).toEqual(
      [],
    );
    get.mockResolvedValue({
      info: async () => ({ state: { messages: 0, last_seq: 4 } }),
    } as never);
    expect(await (await call("GET", "/api/notifications/dlq")).json()).toEqual(
      [],
    );
  });
});

describe("notification DLQ entry", () => {
  it("dismisses an entry with its original, and answers 200 for one already gone", async () => {
    admin();
    const { deleted } = streams([4, 5], [4]);

    for (const seq of [4, 5, 99])
      expect(
        (await call("DELETE", `/api/notifications/dlq/${seq}`)).status,
      ).toBe(200);
    expect(deleted).toEqual([
      [STREAMS.QUEUE, 104],
      [STREAMS.DLQ, 4],
      [STREAMS.DLQ, 5],
    ]);
  });

  it("resends the original and drops both, or 404s when either is gone", async () => {
    admin();
    const { deleted } = streams([4, 5], [4]);
    const publish = spyOn(natsStream, "publish").mockResolvedValue(
      undefined as never,
    );

    expect((await call("POST", "/api/notifications/dlq/4/resend")).status).toBe(
      200,
    );
    expect(publish).toHaveBeenCalledWith(
      TOPICS.NOTIFY,
      new TextEncoder().encode(JSON.stringify(delivery)),
    );
    expect(deleted).toEqual([
      [STREAMS.QUEUE, 104],
      [STREAMS.DLQ, 4],
    ]);
    for (const seq of [5, 99])
      expect(
        (await call("POST", `/api/notifications/dlq/${seq}/resend`)).status,
      ).toBe(404);
  });

  it("rejects a sequence, cursor or limit out of range (400)", async () => {
    admin();
    const get = mock();
    spyOn(manager.streams, "get").mockImplementation(get as never);
    for (const [method, path] of [
      ["GET", "dlq?limit=0"],
      ["GET", "dlq?limit=101"],
      ["GET", "dlq?cursor=0"],
      ["DELETE", "dlq/0"],
      ["POST", "dlq/abc/resend"],
    ] as const)
      expect((await call(method, `/api/notifications/${path}`)).status).toBe(
        400,
      );
    expect(get).not.toHaveBeenCalled();
  });

  it("asks for a token (401) and an admin (403)", async () => {
    expect((await call("GET", "/api/notifications/dlq")).status).toBe(401);
    signIn({ groups: ["writers"] });
    expect((await call("GET", "/api/notifications/dlq")).status).toBe(403);
  });
});
