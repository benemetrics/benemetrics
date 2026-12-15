import { JetStreamError } from "@nats-io/jetstream";
import { manager, natsStream, STREAMS } from "../nats";

const SCAN = 100;

/**
 * The advisories of one consumer in the DLQ stream, newest first, at most
 * `limit` of them below the `cursor` sequence. The stream holds the advisories
 * of every consumer, so each scan reads one window of sequences and keeps the
 * subject's own.
 */
export async function advisories(
  subject: string,
  { limit, cursor }: { limit: number; cursor?: number },
) {
  let state;
  try {
    ({ state } = await (await natsStream.streams.get(STREAMS.DLQ)).info());
  } catch {
    return [];
  }
  const found = [];
  for (
    let end = cursor ?? state.last_seq + 1;
    state.messages > 0 && end > 1 && found.length < limit;
    end -= SCAN
  ) {
    const window = [];
    try {
      for await (const message of await manager.direct.getBatch(STREAMS.DLQ, {
        seq: Math.max(1, end - SCAN),
        batch: SCAN,
        next_by_subj: subject,
      }))
        if (message.seq < end) window.push(message);
    } catch (error) {
      if (!(error instanceof JetStreamError && "code" in error && error.code === 404))
        throw error;
    }
    found.push(...window.reverse());
  }
  return found.slice(0, limit);
}
