import "./arktype-config";
// The DSN-facing API: the routes SDKs and the CLI reach with a DSN, and the
// OTLP gRPC listener. Run it as its own process (Helm `ingest` Deployment,
// `bun backend/ingest-entry.ts` outside the image) so it scales apart from
// the UI. It starts no side effects. The ClickHouse tables and the NATS
// consumers are ensured by the main API boot, which the chart's wait-for-api
// gate orders first.
const { ingest } = await import("./ingest");
const { startGrpcServer } = await import("./grpc-otlp");
const { catalog } = await import("./models-dev");

// The prices and providers that the OTLP traces of AI apps are costed with.
await catalog.refresh();
Bun.cron("0 * * * *", () => catalog.refresh()).unref();

const port = Number(process.env.PORT) || 31338;
const grpcPort = Number(process.env.OTLP_GRPC_PORT ?? 4317);
const grpcServer = grpcPort > 0 ? startGrpcServer(grpcPort) : undefined;

ingest.listen(port, () => {
  console.log(`[ingest] listening on port ${port}`);
  if (grpcServer) console.log(`[ingest] OTLP gRPC listening on port ${grpcPort}`);
});

for (const signal of ["SIGTERM", "SIGINT"] as const)
  process.on(signal, async () => {
    grpcServer?.close();
    await Promise.race([ingest.stop(), Bun.sleep(5_000)]);
    process.exit(0);
  });
