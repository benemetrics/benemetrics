import { describe, expect, it } from "bun:test";

const upstream = new URL(process.env.NATS_SERVERS || "nats://localhost:4222");

function lateProxy(delayMs: number) {
  const probe = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: { data() {} },
  });
  const port = probe.port;
  probe.stop(true);

  type Client = { toNats: Promise<Bun.Socket> };
  let server: Bun.TCPSocketListener<Client> | undefined;
  const timer = setTimeout(() => {
    server = Bun.listen<Client>({
      hostname: "127.0.0.1",
      port,
      socket: {
        open(client) {
          client.data = {
            toNats: Bun.connect({
              hostname: upstream.hostname,
              port: Number(upstream.port || 4222),
              socket: {
                data: (_, chunk) => void client.write(chunk),
                close: () => void client.end(),
              },
            }),
          };
        },
        async data(client, chunk) {
          (await client.data.toNats).write(chunk);
        },
        async close(client) {
          (await client.data.toNats).end();
        },
      },
    });
  }, delayMs);

  return {
    servers: `nats://127.0.0.1:${port}`,
    stop: () => {
      clearTimeout(timer);
      server?.stop(true);
    },
  };
}

const importNats = async (
  servers: string,
  retry: { attempts: number; delayMs: number },
) => {
  const child = Bun.spawn(
    [
      "bun",
      "-e",
      'const { closeNats } = await import("./backend/nats"); await closeNats();',
    ],
    {
      cwd: `${import.meta.dir}/../..`,
      env: {
        ...process.env,
        NATS_SERVERS: servers,
        NATS_AUTH_USER: process.env.NATS_AUTH_USER || "sentries-auth",
        NATS_AUTH_PASSWORD:
          process.env.NATS_AUTH_PASSWORD || "sentries-dev-auth-pass",
        INIT_RETRY_ATTEMPTS: String(retry.attempts),
        INIT_RETRY_DELAY_MS: String(retry.delayMs),
      },
      stdout: "ignore",
      stderr: "ignore",
    },
  );
  return child.exited;
};

describe("nats at boot", () => {
  it("waits for NATS to accept connections", async () => {
    const proxy = lateProxy(1_500);
    try {
      expect(await importNats(proxy.servers, { attempts: 40, delayMs: 200 })).toBe(0);
    } finally {
      proxy.stop();
    }
  }, 30_000);

  it("gives up once its attempts are spent", async () => {
    const proxy = lateProxy(60_000);
    try {
      expect(await importNats(proxy.servers, { attempts: 2, delayMs: 100 })).not.toBe(0);
    } finally {
      proxy.stop();
    }
  }, 30_000);
});
