import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  spyOn,
} from "bun:test";
import http2 from "node:http2";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { appDAO } from "db/dao/apps";
import { events, metrics, TOPICS } from "./../nats";
import { NatsPublishError } from "../nats-bucket";
import { startGrpcServer } from "../grpc-otlp";
import { chatTraceRequest } from "./otlp-wire";

const projectId = "0190f5a0-0000-7000-8000-000000000001";
const appId = "0190f5a0-0000-7000-8000-00000000000a";
const publicKey = "0".repeat(32);
const traceId = "0af7651916cd43dd8448eb211c80319c";
const spanId = "b7ad6b7169203331";
const exportPath =
  "/opentelemetry.proto.collector.trace.v1.TraceService/Export";

const server = startGrpcServer(0);
const listening = new Promise<void>((resolve) =>
  server.once("listening", resolve),
);
const port = () => (server.address() as AddressInfo).port;
beforeAll(() => listening);
afterAll(() => server.close());

function app() {
  spyOn(appDAO, "findByPublicKey").mockResolvedValue({
    id: appId,
    projectId,
    platform: "service",
    allowedOrigins: [],
    publicKey,
    logConfig: null,
    aiConfig: null,
  });
  spyOn(metrics, "push").mockReturnValue(undefined as never);
  return spyOn(events, "push").mockReturnValue(undefined as never);
}

const frame = (message: Uint8Array, compressed = false) =>
  Buffer.concat([
    Buffer.from([compressed ? 1 : 0]),
    Buffer.from(new Uint32Array([message.length]).buffer).reverse(),
    message,
  ]);

function call(
  body: Uint8Array,
  headers: Record<string, string> = { "x-glitchlog-key": publicKey },
  path = exportPath,
) {
  return new Promise<{
    status: unknown;
    grpcStatus: string | undefined;
    grpcMessage: string | undefined;
    body: Buffer;
  }>((resolve, reject) => {
    const client = http2.connect(`http://127.0.0.1:${port()}`);
    const request = client.request({
      ":method": "POST",
      ":path": path,
      "content-type": "application/grpc",
      te: "trailers",
      ...headers,
    });
    const chunks: Buffer[] = [];
    let responseHeaders: http2.IncomingHttpHeaders = {};
    let trailers: http2.IncomingHttpHeaders = {};
    request.on("response", (value) => (responseHeaders = value));
    request.on("trailers", (value) => (trailers = value));
    request.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    request.on("error", reject);
    request.on("end", () => {
      client.close();
      const grpc = (name: string) =>
        (trailers[name] ?? responseHeaders[name]) as string | undefined;
      resolve({
        status: responseHeaders[":status"],
        grpcStatus: grpc("grpc-status"),
        grpcMessage: grpc("grpc-message"),
        body: Buffer.concat(chunks),
      });
    });
    request.end(body);
  });
}

afterEach(() => {
  delete process.env.INGEST_MAX_OTLP_SPANS;
});

describe("OTLP over gRPC", () => {
  it("stores the exported trace and answers with an empty response", async () => {
    const pushed = app();
    const result = await call(frame(chatTraceRequest(traceId, spanId)));
    expect(result).toMatchObject({ status: 200, grpcStatus: "0" });
    expect(result.body).toEqual(Buffer.alloc(5));
    const [, message] = pushed.mock.calls.find(
      ([subject]) => subject === `${TOPICS.EVENTS}.${projectId}.${appId}`,
    )!;
    expect(
      JSON.parse((message as { envelopeItems: string }).envelopeItems),
    ).toMatchObject([
      { header: { type: "transaction" }, payload: { trace_id: traceId } },
    ]);
  });

  it("reads a gzip-compressed message", async () => {
    const pushed = app();
    const message = gzipSync(chatTraceRequest(traceId, spanId));
    const result = await call(frame(message, true), {
      "x-glitchlog-key": publicKey,
      "grpc-encoding": "gzip",
    });
    expect(result.grpcStatus).toBe("0");
    expect(pushed).toHaveBeenCalled();
  });

  it("takes the key from the Sentry auth header too", async () => {
    app();
    const result = await call(frame(chatTraceRequest(traceId, spanId)), {
      "x-sentry-auth": `Sentry sentry_key=${publicKey}`,
    });
    expect(result.grpcStatus).toBe("0");
  });

  it("answers UNAUTHENTICATED (16) for a missing or unknown key", async () => {
    const pushed = app();
    spyOn(appDAO, "findByPublicKey").mockResolvedValue(undefined as never);
    expect(
      (await call(frame(chatTraceRequest(traceId, spanId)), {})).grpcStatus,
    ).toBe("16");
    expect(
      (
        await call(frame(chatTraceRequest(traceId, spanId)), {
          "x-glitchlog-key": "f".repeat(32),
        })
      ).grpcStatus,
    ).toBe("16");
    expect(pushed).not.toHaveBeenCalled();
  });

  it("answers INVALID_ARGUMENT (3) for a message that does not decode", async () => {
    const pushed = app();
    const message = chatTraceRequest(traceId, spanId);
    expect((await call(frame(message.subarray(0, 12)))).grpcStatus).toBe("3");
    expect((await call(Buffer.from([0, 0]))).grpcStatus).toBe("3");
    expect(pushed).not.toHaveBeenCalled();
  });

  it("answers RESOURCE_EXHAUSTED (8) over the span or byte caps", async () => {
    const pushed = app();
    process.env.INGEST_MAX_OTLP_SPANS = "0";
    expect(
      (await call(frame(chatTraceRequest(traceId, spanId)))).grpcStatus,
    ).toBe("8");
    delete process.env.INGEST_MAX_OTLP_SPANS;
    process.env.INGEST_MAX_OTLP_BYTES = "10";
    expect(
      (await call(frame(chatTraceRequest(traceId, spanId)))).grpcStatus,
    ).toBe("8");
    delete process.env.INGEST_MAX_OTLP_BYTES;
    expect(pushed).not.toHaveBeenCalled();
  });

  it("answers UNAVAILABLE (14) when the publish fails", async () => {
    const pushed = app();
    pushed.mockRejectedValue(new NatsPublishError(new Error("down")));
    expect(
      (await call(frame(chatTraceRequest(traceId, spanId)))).grpcStatus,
    ).toBe("14");
  });

  it("answers UNIMPLEMENTED (12) for any other method", async () => {
    app();
    const result = await call(
      frame(Buffer.alloc(0)),
      { "x-glitchlog-key": publicKey },
      "/opentelemetry.proto.collector.logs.v1.LogsService/Export",
    );
    expect(result.grpcStatus).toBe("12");
  });
});

describe("gRPC listener failures", () => {
  it("logs a port that is taken and carries on", async () => {
    const logged = spyOn(console, "error").mockImplementation(() => {});
    const second = startGrpcServer(port());
    await Bun.sleep(100);
    second.close();
    expect(logged.mock.calls.flat().join(" ")).toContain("OTLP gRPC");
  });

  it("does not crash when the client cancels while the trace is being stored", async () => {
    const rejections: unknown[] = [];
    const record = (reason: unknown) => rejections.push(reason);
    process.on("unhandledRejection", record);
    app().mockImplementation(async () => {
      await Bun.sleep(100);
    });
    const client = http2.connect(`http://127.0.0.1:${port()}`);
    client.on("error", () => {});
    const request = client.request({
      ":method": "POST",
      ":path": exportPath,
      "content-type": "application/grpc",
      "x-glitchlog-key": publicKey,
    });
    request.on("error", () => {});
    request.end(frame(chatTraceRequest(traceId, spanId)));
    await Bun.sleep(30);
    request.close(http2.constants.NGHTTP2_CANCEL);
    client.close();
    await Bun.sleep(200);
    process.off("unhandledRejection", record);
    expect(rejections).toEqual([]);
  });
});
