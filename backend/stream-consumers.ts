/**
 * The durable JetStream consumer names. Each deployment gets its own
 * consumers (prefixed by NODE_ENV) so tests and dev never split each
 * other's messages: a workqueue/interest stream deletes a message once
 * any consumer acks it.
 */
import { env } from "bun";

const prefix = env.NODE_ENV === "test" ? "test-" : "";

export const STREAM_CONSUMERS = {
  events: `${prefix}benemetrics-backend-consumer-events`,
  notifications: `${prefix}benemetrics-backend-consumer-notifications`,
  appPurges: `${prefix}benemetrics-backend-consumer-app-purges`,
  projectDeletes: `${prefix}benemetrics-backend-consumer-project-deletes`,
} as const;
