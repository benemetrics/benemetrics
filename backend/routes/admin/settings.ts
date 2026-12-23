import { Elysia } from "elysia";
import { type as arktype } from "arktype";
import { retentionDAO } from "clickhouse";
import { setBucketTtl } from "../../s3-ttl";

export const settingsRoutes = new Elysia({ prefix: "/settings" })
  .get("/events-ttl", async () => ({
    events: await retentionDAO.read(),
  }))
  .put(
    "/events-ttl",
    async ({ body }) => {
      // ClickHouse is the source of truth; S3 follows best-effort and its
      // failure is reported so the UI can warn without failing the save.
      const events = await retentionDAO.set(body.amount, body.unit);
      return { events, s3Error: (await setBucketTtl(body.amount, body.unit)).error };
    },
    {
      body: arktype({
        amount: "0 <= number.integer <= 1200",
        unit: "'day' | 'week' | 'month' | 'year'",
      }),
    },
  );
