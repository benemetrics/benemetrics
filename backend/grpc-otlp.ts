import http2 from "node:http2";
import { gunzipSync } from "node:zlib";
import { ElysiaCustomStatusResponse } from "elysia";
import { authorizedApp } from "./auth";
import { ingestLimits } from "./ingest-limits";
import { ingestOtlpTraces } from "./domain/otlp-ingest";
import { decodeTraceRequest } from "./protocol/otlp-proto";
import { NatsPayloadTooLargeError, NatsPublishError } from "./nats-bucket";
import { observability } from "./observability";

class GrpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

function failure(error: unknown): GrpcError {
  if (error instanceof GrpcError) return error;
  if (error instanceof NatsPayloadTooLargeError)
    return new GrpcError(8, "Telemetry message exceeds the broker limit");
  if (error instanceof NatsPublishError) {
    observability.report(error);
    return new GrpcError(14, "Telemetry temporarily unavailable");
  }
  if (error instanceof ElysiaCustomStatusResponse) {
    if (Number(error.code) >= 500) observability.report(error);
    const { error: message } = error.response as { error?: string };
    return new GrpcError(
      { 400: 3, 401: 16, 413: 8 }[Number(error.code)] ?? 13,
      message ?? "Request failed",
    );
  }
  observability.report(error);
  return new GrpcError(13, "Internal error");
}

function readBody(stream: http2.ServerHttp2Stream, maxBytes: number) {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    stream.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes)
        reject(
          new GrpcError(8, `Request body exceeds the ${maxBytes} byte limit`),
        );
      else chunks.push(chunk);
    });
    stream.on("end", () => resolve(Buffer.concat(chunks)));
    stream.on("error", reject);
    stream.on("close", () => reject(new GrpcError(1, "Request cancelled")));
  });
}

function messageOf(body: Buffer, encoding: unknown, maxBytes: number) {
  if (body.length < 5 || body.length !== 5 + body.readUInt32BE(1))
    throw new GrpcError(3, "Expected one length-prefixed message");
  const message = body.subarray(5);
  if (body[0] === 0) return message;
  if (encoding !== "gzip")
    throw new GrpcError(12, "Unsupported message compression");
  try {
    return gunzipSync(message, { maxOutputLength: maxBytes });
  } catch (error) {
    throw error instanceof RangeError
      ? new GrpcError(8, `Message exceeds the ${maxBytes} byte limit`)
      : new GrpcError(3, "Invalid compressed message");
  }
}

async function exportTraces(
  stream: http2.ServerHttp2Stream,
  headers: http2.IncomingHttpHeaders,
) {
  const { app } = await authorizedApp({
    request: new Request("http://grpc.local/", {
      headers: Object.fromEntries(
        Object.entries(headers).filter(
          ([name, value]) => !name.startsWith(":") && typeof value === "string",
        ),
      ) as Record<string, string>,
    }),
  });
  const { maxOtlpBytes, maxOtlpSpans } = ingestLimits();
  const body = await readBody(stream, maxOtlpBytes);
  const message = messageOf(body, headers["grpc-encoding"], maxOtlpBytes);
  const request = (() => {
    try {
      return decodeTraceRequest(message, maxOtlpSpans);
    } catch (error) {
      throw error instanceof RangeError && error.message === "Too many spans"
        ? new GrpcError(8, `OTLP request carries more than ${maxOtlpSpans} spans`)
        : new GrpcError(3, "Invalid OTLP traces payload");
    }
  })();
  await ingestOtlpTraces(app, request);
}

export function startGrpcServer(port: number) {
  const server = http2.createServer({ settings: { maxConcurrentStreams: 32 } });
  server.on("sessionError", () => {});
  server.on("error", (error) =>
    console.error(`[Server] OTLP gRPC listener failed: ${error.message}`),
  );
  server.on(
    "stream",
    async (
      stream: http2.ServerHttp2Stream,
      headers: http2.IncomingHttpHeaders,
    ) => {
      stream.on("error", () => {});
      stream.setTimeout(30_000, () => stream.close(http2.constants.NGHTTP2_CANCEL));
      if (
        headers[":path"] !==
          "/opentelemetry.proto.collector.trace.v1.TraceService/Export" ||
        !String(headers["content-type"]).startsWith("application/grpc")
      ) {
        stream.respond(
          {
            ":status": 200,
            "content-type": "application/grpc",
            "grpc-status": "12",
            "grpc-message": "Only TraceService/Export is served",
          },
          { endStream: true },
        );
        return;
      }
      try {
        await exportTraces(stream, headers);
        stream.respond(
          { ":status": 200, "content-type": "application/grpc" },
          { waitForTrailers: true },
        );
        stream.on("wantTrailers", () =>
          stream.sendTrailers({ "grpc-status": "0" }),
        );
        stream.end(Buffer.alloc(5));
      } catch (error) {
        if (stream.destroyed || stream.headersSent) return;
        const { code, message } = failure(error);
        stream.respond(
          {
            ":status": 200,
            "content-type": "application/grpc",
            "grpc-status": String(code),
            "grpc-message": encodeURIComponent(message),
          },
          { endStream: true },
        );
      }
    },
  );
  server.listen(port);
  return server;
}
