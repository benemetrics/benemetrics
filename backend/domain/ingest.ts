import { events, metrics, TOPICS } from "../nats";
import { createHash } from "node:crypto";
import { extractMetricSamples } from "./metrics-samples";
import type { BenemetricsEventMessage } from "../protocol/events";
import { convertSpanToTransaction } from "./span-transaction";
import {
  extractEventId,
  extractRelease,
  isErrorEvent,
  isEvent,
  isSpan,
  type ParsedEnvelope,
  type ParsedItem,
} from "./envelope";
import { extractIssueDigests } from "./issue-digest";
import { symbolicateFrames } from "../source-maps";
import { offloadReplayItems } from "./replays";
import { observability } from "../observability";

export async function sdkItems(
  app: { projectId: string; id: string; platform: string },
  parsed: ParsedEnvelope,
): Promise<ParsedEnvelope> {
  if (app.platform === "service" || app.platform === "ai")
    return {
      header: parsed.header,
      items: parsed.items.filter(
        (item) =>
          !["replay_event", "replay_recording"].includes(item.header.type),
      ),
    };
  for (const { payload } of parsed.items.filter(isErrorEvent))
    await symbolicateFrames(app.id, payload).catch((e) => {
      console.error("[source-maps] symbolication failed:", e);
      observability.report(e);
    });
  const eventId = extractEventId(parsed);
  return {
    header: { ...parsed.header, event_id: eventId },
    items: await offloadReplayItems(parsed.items, {
      projectId: app.projectId,
      appId: app.id,
      messageId: eventId,
    }),
  };
}

export async function ingest(
  app: { projectId: string; id: string },
  parsed: ParsedEnvelope,
  type: BenemetricsEventMessage["type"],
): Promise<{ id: string }> {
  const items = parsed.items.map((item) =>
    isSpan(item) ? convertSpanToTransaction(item) : item,
  );
  const eventId = extractEventId({ header: parsed.header, items });
  const later = items.filter(isEvent).slice(1);
  const laterSet = new Set<ParsedItem>(later);
  const groups = [
    { id: eventId, items: items.filter((item) => !laterSet.has(item)) },
    ...later.map((item, index) => ({
      id:
        item.payload.event_id ??
        createHash("sha256")
          .update(JSON.stringify(["envelope-event", eventId, index + 1]))
          .digest("hex"),
      items: [item],
    })),
  ];
  const outgoing = groups.map(({ id, items: original }, index) => {
    const group = original.map((item) =>
      isEvent(item) && !item.payload.event_id
        ? { ...item, payload: { ...item.payload, event_id: id } }
        : item,
    );
    const header = index === 0 ? parsed.header : { ...parsed.header, event_id: id };
    const message: BenemetricsEventMessage = {
      id,
      projectId: app.projectId,
      appId: app.id,
      envelopeHeader: JSON.stringify(header),
      envelopeItems: JSON.stringify(group),
      issueEvents: JSON.stringify(
        extractIssueDigests(group).filter(
          (digest) => type !== "log" || ["warning", "error", "fatal"].includes(digest.level),
        ),
      ),
      release: extractRelease({ items: group }) ?? "",
      receivedAt: new Date().toISOString(),
      type,
    };
    return {
      message,
      samples: extractMetricSamples({
        projectId: app.projectId,
        appId: app.id,
        eventId: id,
        items: group,
        receivedAt: message.receivedAt,
      }),
    };
  });
  await Promise.all(
    outgoing.flatMap(({ message, samples }) => [
      events.push(`${TOPICS.EVENTS}.${app.projectId}.${app.id}`, message),
      events.push(`${TOPICS.LIVE}.events.${app.id}`, {
        id: message.id,
        receivedAt: message.receivedAt,
        envelopeItems: message.envelopeItems,
      }),
      ...(samples.length ? [metrics.push(TOPICS.METRICS, samples)] : []),
    ]),
  );
  return { id: eventId };
}
