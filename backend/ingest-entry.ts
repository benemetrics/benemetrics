import "./arktype-config";
const { ingest } = await import("./ingest");
const { startGrpcServer } = await import("./grpc-otlp");
const { catalog } = await import("./models-dev");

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
