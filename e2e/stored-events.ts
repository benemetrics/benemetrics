import {
  eventPayloads,
  type StoredEventRecord,
} from "frontend/src/lib/event-view";

export const parseStoredEvent = (record: StoredEventRecord) => ({
  ...record,
  ...eventPayloads(record.envelopeItems),
  itemTypes: (
    JSON.parse(record.envelopeItems) as Array<{ header: { type: string } }>
  ).map(({ header }) => header.type),
});
