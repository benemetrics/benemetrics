export type CapturedSpan = {
  op: string;
  description: string;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  data: Record<string, unknown>;
  durationMs: number;
};

export type CapturedTransaction = {
  name: string;
  op?: string;
  traceId: string;
  spanId: string;
  durationMs: number;
  status?: string;
  spans: CapturedSpan[];
};

export type CapturedError = { message: string; traceId?: string };

export type CaptureListener = {
  dsn: string;
  transactions(): CapturedTransaction[];
  errors(): CapturedError[];
  stop(): void;
};

const cors = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type, x-sentry-auth, sentry-trace, baggage",
  "access-control-allow-methods": "POST, OPTIONS",
};

const milliseconds = (start: number, end: number) => (end - start) * 1000;

export function startCaptureListener(): CaptureListener {
  const transactions: CapturedTransaction[] = [];
  const errors: CapturedError[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
      const lines = (await request.text()).split("\n");
      for (let i = 1; i + 1 < lines.length; i += 2) {
        try {
          const header = JSON.parse(lines[i] as string);
          const payload = JSON.parse(lines[i + 1] as string);
          const trace = payload.contexts?.trace;
          if (header.type === "transaction") {
            transactions.push({
              name: payload.transaction,
              op: trace?.op,
              traceId: trace?.trace_id,
              spanId: trace?.span_id,
              durationMs: milliseconds(payload.start_timestamp, payload.timestamp),
              status: trace?.status,
              spans: (payload.spans ?? []).map((span: any) => ({
                op: span.op,
                description: span.description,
                traceId: span.trace_id,
                spanId: span.span_id,
                parentSpanId: span.parent_span_id,
                data: span.data ?? {},
                durationMs: milliseconds(span.start_timestamp, span.timestamp),
              })),
            });
          } else if (header.type === "event") {
            errors.push({
              message: payload.exception?.values?.[0]?.value ?? payload.message,
              traceId: trace?.trace_id,
            });
          }
        } catch {
          continue;
        }
      }
      return new Response("{}", { headers: cors });
    },
  });
  return {
    dsn: `http://e2e@127.0.0.1:${server.port}/1`,
    transactions: () => transactions,
    errors: () => errors,
    stop: () => void server.stop(true),
  };
}
