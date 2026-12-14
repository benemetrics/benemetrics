import { describe, expect, it } from "bun:test";

const upstream = new URL(process.env.DATABASE_URL!);

function lateProxy(delayMs: number) {
  const probe = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: { data() {} },
  });
  const port = probe.port;
  probe.stop(true);

  type Client = { data: { toDatabase: Promise<Bun.Socket> } };
  let server: Bun.TCPSocketListener<Client["data"]> | undefined;
  const timer = setTimeout(() => {
    server = Bun.listen<Client["data"]>({
      hostname: "127.0.0.1",
      port,
      socket: {
        open(client) {
          client.data = {
            toDatabase: Bun.connect({
              hostname: upstream.hostname,
              port: Number(upstream.port),
              socket: {
                data: (_, chunk) => void client.write(chunk),
                close: () => void client.end(),
              },
            }),
          };
        },
        async data(client, chunk) {
          (await client.data.toDatabase).write(chunk);
        },
        async close(client) {
          (await client.data.toDatabase).end();
        },
      },
    });
  }, delayMs);

  return {
    url: Object.assign(new URL(upstream), { hostname: "127.0.0.1", port }).href,
    stop: () => {
      clearTimeout(timer);
      server?.stop(true);
    },
  };
}

const importDb = async (
  url: string,
  retry: { attempts: number; delayMs: number },
) => {
  const child = Bun.spawn(["bun", "-e", 'await import("db")'], {
    cwd: `${import.meta.dir}/../..`,
    env: {
      ...process.env,
      DATABASE_URL: url,
      INIT_RETRY_ATTEMPTS: String(retry.attempts),
      INIT_RETRY_DELAY_MS: String(retry.delayMs),
    },
    stdout: "ignore",
    stderr: "ignore",
  });
  return child.exited;
};

describe("db at boot", () => {
  it("waits for Postgres to accept connections", async () => {
    const proxy = lateProxy(1_200);
    try {
      expect(await importDb(proxy.url, { attempts: 40, delayMs: 100 })).toBe(0);
    } finally {
      proxy.stop();
    }
  });

  it("gives up once its attempts are spent", async () => {
    const proxy = lateProxy(60_000);
    try {
      expect(await importDb(proxy.url, { attempts: 3, delayMs: 50 })).not.toBe(0);
    } finally {
      proxy.stop();
    }
  });
});
