/**
 * The admin notification DLQ routes over a stub JetStream: the paging, the
 * advisory-to-original resolution and its fallbacks, and the input checks.
 * The real streams are integration tested (backend/tests/50).
 */
import {
  describe, expect, it, mock,
  spyOn,
} from "bun:test";
import { JetStreamError } from "@nats-io/jetstream";
import {
  manager, MAX_DELIVERIES, natsStream, STREAMS,
  TOPICS,
} from "../nats";
import { call, signIn } from "./helpers";

const admin = () => signIn({ groups: ["admin"] });
const advisory = (seq: number, subject = MAX_DELIVERIES.notifications) => ({
  seq,
  subject,
  time: "2026-12-09T10:00:00.000Z",
  json: () => ({ stream_seq: 100 + seq, deliveries: 5 }),
});
const delivery = {
  notification: { title: "Down" },
  channel: { id: "c", name: "ops", type: "webhook" },
};

/**
 * The DLQ holds the notification advisories `seqs` and the events advisories
 * `others`; the queue still holds the originals of `kept`.
 */
function streams(
  seqs: number[],
  kept: number[],
  others: number[] = [],
  raw: Record<number, string> = {},
) {
  const deleted: [string, number][] = [];
  const stream = (name: string, messages: Map<number, unknown>) => ({
    getMessage: async ({ seq }: { seq: number }) =>
      messages.get(seq) ?? Promise.reject(new Error("no message")),
    deleteMessage: async (seq: number) => void deleted.push([name, seq]),
  });
  const dlq = stream(STREAMS.DLQ, new Map(seqs.map((s) => [s, advisory(s)])));
  const all = [
    ...seqs.map((s) => advisory(s)),
    ...others.map((s) => advisory(s, MAX_DELIVERIES.events)),
  ].sort((a, b) => a.seq - b.seq);
  const queue = stream(
    STREAMS.QUEUE,
    new Map(
      kept.map((s) => [
        100 + s,
        {
          seq: 100 + s,
          data: new TextEncoder().encode(raw[s] ?? JSON.stringify(delivery)),
          json: () => {
            if (raw[s] !== undefined) throw new SyntaxError("bad json");
            return delivery;
          },
        },
      ]),
    ),
  );
  spyOn(manager.streams, "get").mockImplementation((async (name: string) =>
    name === STREAMS.DLQ ? dlq : queue) as never);
  spyOn(natsStream.streams, "get").mockResolvedValue({
    info: async () => ({
      state: { messages: all.length, last_seq: Math.max(0, ...all.map((m) => m.seq)) },
    }),
  } as never);
  const getBatch = spyOn(manager.direct, "getBatch").mockImplementation((async (
    _stream: string,
    { seq, batch, next_by_subj }: { seq: number; batch: number; next_by_subj: string },
  ) =>
    all
      .filter((m) => m.seq >= seq && m.subject === next_by_subj)
      .slice(0, batch)) as never);
  return { deleted, getBatch };
}

describe("notification DLQ list", () => {
  it("pages below the cursor, newest first, marking an original that is gone, showing the raw message of one that could not be parsed, and starting from the newest without a cursor", async () => {
    {
      admin();
      const { getBatch } = streams([6, 7, 8, 9, 10], [7]);

      const response = await call(
        "GET",
        "/api/notifications/dlq?limit=3&cursor=9",
      );

      expect(getBatch).toHaveBeenCalledWith(STREAMS.DLQ, {
        seq: 1,
        batch: 100,
        next_by_subj: MAX_DELIVERIES.notifications,
      });
      expect(await response.json()).toEqual([
        {
          seq: 8,
          notification: null,
          channel: null,
          attempts: 5,
          preview: null,
          error: "original delivery unavailable",
          failedAt: "2026-12-09T10:00:00.000Z",
        },
        {
          seq: 7,
          ...delivery,
          preview: null,
          attempts: 5,
          error: "max deliveries exceeded",
          failedAt: "2026-12-09T10:00:00.000Z",
        },
        expect.objectContaining({ seq: 6 }),
      ]);
    }
    {
      mock.clearAllMocks();
      admin();
      streams([7], [7], [], { 7: `{"title":${"x".repeat(600)}` });

      const response = await call("GET", "/api/notifications/dlq");

      expect(await response.json()).toEqual([
        {
          seq: 7,
          notification: null,
          channel: null,
          attempts: 5,
          preview: `{"title":${"x".repeat(600)}`.slice(0, 500),
          error: "unparsable delivery",
          failedAt: "2026-12-09T10:00:00.000Z",
        },
      ]);
    }
    {
      mock.clearAllMocks();
      admin();
      const { getBatch } = streams([1, 2, 3], []);
      await call("GET", "/api/notifications/dlq");
      expect(getBatch).toHaveBeenCalledWith(STREAMS.DLQ, {
        seq: 1,
        batch: 100,
        next_by_subj: MAX_DELIVERIES.notifications,
      });
    }
  });

  it("answers an empty page when no advisory of the consumer is stored or the DLQ is missing or empty, and lists only the notification advisories, scanning back past other entries", async () => {
    {
      admin();
      const { getBatch } = streams([], [], [3, 4]);
      getBatch.mockRejectedValue(
        Object.assign(new JetStreamError("message not found"), { code: 404 }),
      );

      expect(await (await call("GET", "/api/notifications/dlq")).json()).toEqual([]);
    }
    {
      mock.clearAllMocks();
      admin();
      const { getBatch } = streams([1, 250], [], [2, 120, 249]);

      const entries = (await (
        await call("GET", "/api/notifications/dlq?limit=2")
      ).json()) as { seq: number }[];

      expect(entries.map(({ seq }) => seq)).toEqual([250, 1]);
      expect(getBatch).toHaveBeenCalledTimes(3);
    }
    {
      mock.clearAllMocks();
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
    }
  });
});

describe("notification DLQ entry", () => {
  it("dismisses an entry with its original, answering 200 for one gone, and resends the original and drops both, or 404s when either is gone", async () => {
    {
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
    }
    {
      mock.clearAllMocks();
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
    }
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
