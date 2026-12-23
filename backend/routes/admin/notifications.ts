import { Elysia } from "elysia";
import { type as arktype } from "arktype";
import {
  manager, MAX_DELIVERIES, natsStream, STREAMS,
  TOPICS,
} from "../../nats";
import { advisories } from "../../domain/dead-letters";
import { assertFound } from "../../domain/route-schemas";
import type { NotificationDelivery } from "../../protocol/notifications";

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
      const dead = await advisories(MAX_DELIVERIES.notifications, {
        limit,
        cursor,
      });
      if (dead.length === 0) return [];
      const queue = await manager.streams.get(STREAMS.QUEUE);
      const entries = [];
      for (const message of dead) {
        const advisory = message.json<Advisory>();
        const original = await readMessage(queue, advisory.stream_seq);
        let delivery: NotificationDelivery | undefined;
        try {
          delivery = original?.json<NotificationDelivery>();
        } catch {}
        entries.push({
          seq: message.seq,
          notification: delivery?.notification ?? null,
          channel: delivery?.channel ?? null,
          attempts: advisory.deliveries,
          preview:
            original && !delivery
              ? new TextDecoder().decode(original.data).slice(0, 500)
              : null,
          error: delivery
            ? "max deliveries exceeded"
            : original
              ? "unparsable delivery"
              : "original delivery unavailable",
          failedAt: new Date(message.time).toISOString(),
        });
      }
      return entries;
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
        if (!message) return;
        const queue = await manager.streams.get(STREAMS.QUEUE);
        const original = await readMessage(
          queue,
          message.json<Advisory>().stream_seq,
        );
        if (original) await queue.deleteMessage(original.seq, true);
        await stream.deleteMessage(seq, true);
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
