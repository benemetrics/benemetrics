import { Elysia } from "elysia";
import { type as arktype } from "arktype";
import { manager, natsStream, STREAMS, TOPICS } from "../nats";
import { assertFound } from "../domain/route-schemas";
import type { NotificationDelivery } from "../protocol/notifications";

// The DLQ stream carries the notification consumer's MAX_DELIVERIES
// advisories only (nats.ts pins the subject). The original delivery still
// lives in the QUEUE stream (unacked until its TTL), so it is read back by
// the advisory's stream sequence.
interface Advisory {
  stream_seq: number;
  deliveries: number;
}

async function readMessage(
  stream: Awaited<ReturnType<typeof manager.streams.get>>,
  seq: number,
) {
  try {
    return await stream.getMessage({ seq });
  } catch {
    return null;
  }
}

const seqType = arktype("string.integer.parse").to("number.integer > 0");

export const notificationRoutes = new Elysia({
  prefix: "/notifications",
})
  .get(
    "/dlq",
    async ({ query: { limit = 20, cursor } }) => {
      // An empty (or not-yet-created) DLQ is a normal empty page, not an
      // error: `getBatch` rejects when the stream has no messages.
      let info;
      try {
        info = await (await natsStream.streams.get(STREAMS.DLQ)).info();
      } catch {
        return [];
      }
      if (info.state.messages === 0) return [];
      const queue = await manager.streams.get(STREAMS.QUEUE);
      // `cursor` is the lowest seq of the previous page. The next page is the
      // `limit` entries below it; without a cursor, the newest `limit`.
      const entries = [];
      for await (const message of await manager.direct.getBatch(STREAMS.DLQ, {
        seq: Math.max(1, (cursor ?? info.state.last_seq + 1) - limit),
        batch: limit,
      })) {
        if (cursor !== undefined && message.seq >= cursor) continue;
        const advisory = message.json<Advisory>();
        const delivery = (
          await readMessage(queue, advisory.stream_seq)
        )?.json<NotificationDelivery>();
        entries.push({
          seq: message.seq,
          notification: delivery?.notification ?? null,
          channel: delivery?.channel ?? null,
          attempts: advisory.deliveries,
          error: delivery
            ? "max deliveries exceeded"
            : "original delivery unavailable",
          failedAt: new Date(message.time).toISOString(),
        });
      }
      return entries.sort((a, b) => b.seq - a.seq);
    },
    {
      query: arktype({
        "cursor?": seqType,
        "limit?": arktype("string.integer.parse").to("1 <= number <= 100"),
      }),
    },
  )
  .group("/dlq/:seq", { params: arktype({ seq: seqType }) }, (dlq) =>
    dlq
      .delete("", async ({ params: { seq } }) => {
        const stream = await manager.streams.get(STREAMS.DLQ);
        const message = await readMessage(stream, seq);
        if (!message) return { dismissed: false };
        const queue = await manager.streams.get(STREAMS.QUEUE);
        const original = await readMessage(
          queue,
          message.json<Advisory>().stream_seq,
        );
        if (original) await queue.deleteMessage(original.seq, true);
        return { dismissed: await stream.deleteMessage(seq, true) };
      })
      .post("/resend", async ({ params: { seq } }) => {
        const stream = await manager.streams.get(STREAMS.DLQ);
        const message = await assertFound(readMessage(stream, seq));
        const queue = await manager.streams.get(STREAMS.QUEUE);
        const original = await assertFound(
          readMessage(queue, message.json<Advisory>().stream_seq),
        );
        await natsStream.publish(TOPICS.NOTIFY, original.data);
        // The original sat unacked in QUEUE after max_deliver; the
        // republished copy replaces it.
        await queue.deleteMessage(original.seq, true);
        await stream.deleteMessage(seq, true);
      }),
  );
