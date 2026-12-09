// The NATS subjects and streams, apart from the connection (nats.ts), so
// code and unit tests can name them without connecting.
export const TOPICS = {
  EVENTS: "benemetrics.events",
  LIVE: "benemetrics.live",
  METRICS: "benemetrics.metrics",
  FLAGS_CHANGED: "flags.changed",
  FLAGS_PING: "flags.ping",
  NOTIFY: "snotify.deliver",
  APP_PURGE: "benemetrics.apps.purge",
  APP_DELETE: "benemetrics.apps.delete",
  PROJECT_DELETE: "benemetrics.projects.delete",
  PROJECT_DUPLICATE: "benemetrics.projects.duplicate",
};

export const FLAG_CHANGE_SUBJECT = TOPICS.FLAGS_CHANGED;
export const FLAG_PING = TOPICS.FLAGS_PING;

export const STREAMS = {
  CONSUMERS: "CONSUMERS",
  QUEUE: "QUEUE",
  DLQ: "DLQ",
};
