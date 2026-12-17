import { expect, it } from "bun:test";
import { AsyncLocalStorage } from "node:async_hooks";
import { traceSql } from "../../db/trace-sql";
import type { SpanOptions } from "../observability";

type Recorded = SpanOptions & { depth: number };

function recorder() {
  const spans: Recorded[] = [];
  const context = new AsyncLocalStorage<number>();
  const span = <T>(options: SpanOptions, run: () => T): T => {
    const depth = context.getStore() ?? 0;
    spans.push({ ...options, depth });
    return context.run(depth + 1, run);
  };
  return { spans, span };
}

function fakeClient() {
  const query = (rows: unknown[]): any => ({
    then: (resolve: any, reject: any) => Promise.resolve(rows).then(resolve, reject),
    values: () => query([["value"]]),
  });
  const client: any = Object.assign(() => query(["tagged"]), {
    unsafe: (text: string) => query([text]),
    begin: async (callback: (transaction: any) => unknown) => callback(client),
    savepoint: async (callback: (transaction: any) => unknown) => callback(client),
    reserve: async () => "reserved",
    options: { bigint: false },
  });
  return client;
}

it("times an awaited query named by its SQL text without the parameter values", async () => {
  const { spans, span } = recorder();
  const client = traceSql(fakeClient(), span);
  expect(await client.unsafe("select * from t where id = $1", ["secret-id"])).toEqual(["select * from t where id = $1"]);
  expect(spans).toEqual([
    { name: "select * from t where id = $1", op: "db", attributes: { "db.system": "postgresql" }, depth: 0 },
  ]);
  expect(JSON.stringify(spans)).not.toContain("secret-id");
});

it("times a query read as values", async () => {
  const { spans, span } = recorder();
  expect(await traceSql(fakeClient(), span).unsafe("select 1").values()).toEqual([["value"]]);
  expect(spans).toHaveLength(1);
});

it("times a tagged template call by its text", async () => {
  const { spans, span } = recorder();
  const client = traceSql(fakeClient(), span);
  await client(["select ", ""] as unknown as TemplateStringsArray, 1);
  expect(spans[0]?.name).toBe("select ?");
});

it("creates no span for a query that is never awaited", () => {
  const { spans, span } = recorder();
  traceSql(fakeClient(), span).unsafe("select 1");
  expect(spans).toEqual([]);
});

it("nests queries and savepoints inside a transaction span", async () => {
  const { spans, span } = recorder();
  await traceSql(fakeClient(), span).begin(async (transaction: any) => {
    await transaction.unsafe("select 2");
    await transaction.savepoint(async (inner: any) => {
      await inner.unsafe("select 3");
    });
  });
  expect(spans.map(({ name, op, depth }) => [name, op, depth])).toEqual([
    ["begin", "db.transaction", 0],
    ["select 2", "db", 1],
    ["savepoint", "db.transaction", 1],
    ["select 3", "db", 2],
  ]);
});

it("passes reserve and options through untouched", async () => {
  const { spans, span } = recorder();
  const client = traceSql(fakeClient(), span) as any;
  expect(await client.reserve()).toBe("reserved");
  expect(client.options).toEqual({ bigint: false });
  expect(spans).toEqual([]);
});
