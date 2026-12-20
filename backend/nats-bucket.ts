import { observability } from "./observability";

export class NatsPublishError extends Error {
  constructor(cause: unknown) {
    super("Failed to publish to NATS", { cause });
  }
}

export class NatsPayloadTooLargeError extends Error {}

export class Bucket {
  private buffers = new Map<string, { values: string[]; promise: Promise<void>; resolve: () => void; reject: (error: unknown) => void }>();
  private inflight = new Set<Promise<void>>();
  private stopped = false;
  private timer = setInterval(() => {
    const task = this.flush();
    this.inflight.add(task);
    void task.finally(() => this.inflight.delete(task));
  }, 100);

  constructor(
    private publish: (subject: string, payload: string) => Promise<unknown>,
    private maxPayload: () => number = () => Infinity,
    private packBytes = 65_536,
  ) {}

  push(subject: string, value: unknown): Promise<void> {
    if (this.stopped) return Promise.reject(new NatsPublishError(new Error("NATS buffer is closed")));
    let lines: string[];
    try {
      lines = (Array.isArray(value) ? value : [value]).map((row) => `${JSON.stringify(row)}\n`);
    } catch (error) {
      return Promise.reject(new NatsPublishError(error));
    }
    if (lines.some((line) => Buffer.byteLength(line) > this.maxPayload()))
      return Promise.reject(new NatsPayloadTooLargeError("Telemetry message exceeds the NATS payload limit"));
    let batch = this.buffers.get(subject);
    if (!batch) {
      batch = { values: [], ...Promise.withResolvers<void>() };
      this.buffers.set(subject, batch);
    }
    batch.values.push(...lines);
    return observability.span(
      { name: `publish ${subject.split(".")[0]}`, op: "queue.publish", attributes: { "messaging.system": "nats" } },
      () => batch.promise,
    );
  }

  private async flush(): Promise<void> {
    const pending = this.buffers;
    this.buffers = new Map();
    await Promise.all([...pending].map(async ([subject, batch]) => {
      try {
        let payload = "";
        let bytes = 0;
        for (const line of batch.values) {
          const length = Buffer.byteLength(line);
          if (bytes && bytes + length > Math.min(this.maxPayload(), this.packBytes)) {
            await this.publish(subject, payload);
            payload = "";
            bytes = 0;
          }
          payload += line;
          bytes += length;
        }
        if (payload) await this.publish(subject, payload);
        batch.resolve();
      } catch (error) {
        batch.reject(new NatsPublishError(error));
      }
    }));
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
    await this.flush();
    await Promise.allSettled([...this.inflight]);
  }
}
