/**
 * The admin dead event routes over a stub JetStream: the events advisories
 * resolved to their originals in the CONSUMERS stream, the fallbacks, resend
 * and dismiss. The real streams are integration tested (backend/tests/51).
 */
import {
  describe, expect, it, mock,
  spyOn,
} from "bun:test";
import { manager, MAX_DELIVERIES, natsStream, STREAMS } from "../nats";
import { call, signIn } from "./helpers";

const admin = () => signIn({ groups: ["admin"] });
const subject = "benemetrics.events.project.app";
const data = "{" + "x".repeat(1000);
const advisory = (seq: number, advisorySubject = MAX_DELIVERIES.events) => ({
  seq,
  subject: advisorySubject,
  time: "2026-12-09T10:00:00.000Z",
  json: () => ({ stream_seq: 100 + seq, deliveries: 100 }),
});

/** The DLQ holds the events advisories `seqs`; CONSUMERS still holds the originals of `kept`. */
function streams(seqs: number[], kept: number[]) {
  const deleted: [string, number][] = [];
  const stream = (name: string, messages: Map<number, unknown>) => ({
    getMessage: async ({ seq }: { seq: number }) =>
      messages.get(seq) ?? Promise.reject(new Error("no message")),
    deleteMessage: async (seq: number) => void deleted.push([name, seq]),
  });
  const dlq = stream(STREAMS.DLQ, new Map(seqs.map((s) => [s, advisory(s)])));
  const consumers = stream(
    STREAMS.CONSUMERS,
    new Map(
      kept.map((s) => [
        100 + s,
        { seq: 100 + s, subject, data: new TextEncoder().encode(data) },
      ]),
    ),
  );
  spyOn(manager.streams, "get").mockImplementation((async (name: string) =>
    name === STREAMS.DLQ ? dlq : consumers) as never);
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
      .map((s) => advisory(s))) as never);
  return { deleted, getBatch };
}

describe("dead event list", () => {
  it("lists the events advisories newest first with a preview of the original, marking one that is gone, and answers an empty page for an empty DLQ", async () => {
    {
      admin();
      const { getBatch } = streams([6, 7, 8], [7]);

      const response = await call("GET", "/api/dead-events?limit=3&cursor=9");

      expect(getBatch).toHaveBeenCalledWith(STREAMS.DLQ, {
        seq: 1,
        batch: 100,
        next_by_subj: MAX_DELIVERIES.events,
      });
      expect(await response.json()).toEqual([
        {
          seq: 8,
          subject: null,
          preview: null,
          attempts: 100,
          error: "original event unavailable",
          failedAt: "2026-12-09T10:00:00.000Z",
        },
        {
          seq: 7,
          subject,
          preview: data.slice(0, 500),
          attempts: 100,
          error: "max deliveries exceeded",
          failedAt: "2026-12-09T10:00:00.000Z",
        },
        expect.objectContaining({ seq: 6 }),
      ]);
    }
    {
      mock.clearAllMocks();
      admin();
      streams([], []);
      expect(await (await call("GET", "/api/dead-events")).json()).toEqual([]);
    }
  });
});

describe("dead event entry", () => {
  it("dismisses an entry with its original, answering 200 for one already gone, and resends the original to its subject, 404 when either is gone", async () => {
    {
      admin();
      const { deleted } = streams([4, 5], [4]);
      for (const seq of [4, 5, 99])
        expect((await call("DELETE", `/api/dead-events/${seq}`)).status).toBe(200);
      expect(deleted).toEqual([
        [STREAMS.CONSUMERS, 104],
        [STREAMS.DLQ, 4],
        [STREAMS.DLQ, 5],
      ]);
    }
    {
      mock.clearAllMocks();
      admin();
      const { deleted } = streams([4, 5], [4]);
      const publish = spyOn(natsStream, "publish").mockResolvedValue(undefined as never);

      expect((await call("POST", "/api/dead-events/4/resend")).status).toBe(200);
      expect(publish).toHaveBeenCalledWith(subject, new TextEncoder().encode(data));
      expect(deleted).toEqual([
        [STREAMS.CONSUMERS, 104],
        [STREAMS.DLQ, 4],
      ]);
      for (const seq of [5, 99])
        expect((await call("POST", `/api/dead-events/${seq}/resend`)).status).toBe(404);
    }
  });

  it("rejects a sequence, cursor or limit out of range (400)", async () => {
    admin();
    const get = mock();
    spyOn(manager.streams, "get").mockImplementation(get as never);
    for (const [method, path] of [
      ["GET", "?limit=0"],
      ["GET", "?limit=101"],
      ["GET", "?cursor=0"],
      ["DELETE", "/0"],
      ["POST", "/abc/resend"],
    ] as const)
      expect((await call(method, `/api/dead-events${path}`)).status).toBe(400);
    expect(get).not.toHaveBeenCalled();
  });

  it("asks for a token (401) and an admin (403)", async () => {
    expect((await call("GET", "/api/dead-events")).status).toBe(401);
    signIn({ groups: ["writers"] });
    expect((await call("GET", "/api/dead-events")).status).toBe(403);
  });
});
