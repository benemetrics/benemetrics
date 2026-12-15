import { Elysia } from "elysia";
import { type as arktype } from "arktype";
import { manager, MAX_DELIVERIES, natsStream, STREAMS } from "../../nats";
import { advisories } from "../../domain/dead-letters";
import { assertFound } from "../../domain/route-schemas";

interface Advisory {
  stream_seq: number;
  deliveries: number;
}

const seqType = arktype("string.integer.parse").to("number.integer > 0");

const original = async (advisory: { json: <T>() => T }) =>
  (await manager.streams.get(STREAMS.CONSUMERS))
    .getMessage({ seq: advisory.json<Advisory>().stream_seq })
    .catch(() => null);

export const deadEventRoutes = new Elysia({ prefix: "/dead-events" })
  .get(
    "/",
    async ({ query: { limit = 20, cursor } }) => {
      const entries = [];
      for (const message of await advisories(MAX_DELIVERIES.events, {
        limit,
        cursor,
      })) {
        const event = await original(message);
        entries.push({
          seq: message.seq,
          subject: event?.subject ?? null,
          preview: event
            ? new TextDecoder().decode(event.data).slice(0, 500)
            : null,
          attempts: message.json<Advisory>().deliveries,
          error: event
            ? "max deliveries exceeded"
            : "original event unavailable",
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
  .group("/:seq", { params: arktype({ seq: seqType }) }, (entry) =>
    entry
      .delete("", async ({ params: { seq } }) => {
        const dlq = await manager.streams.get(STREAMS.DLQ);
        const advisory = await dlq.getMessage({ seq }).catch(() => null);
        if (!advisory) return;
        const event = await original(advisory);
        if (event)
          await (await manager.streams.get(STREAMS.CONSUMERS)).deleteMessage(
            event.seq,
            true,
          );
        await dlq.deleteMessage(seq, true);
      })
      .post("/resend", async ({ params: { seq } }) => {
        const dlq = await manager.streams.get(STREAMS.DLQ);
        const advisory = await assertFound(
          dlq.getMessage({ seq }).catch(() => null),
        );
        const event = await assertFound(original(advisory));
        await natsStream.publish(event.subject, event.data);
        await (await manager.streams.get(STREAMS.CONSUMERS)).deleteMessage(
          event.seq,
          true,
        );
        await dlq.deleteMessage(seq, true);
      }),
  );
