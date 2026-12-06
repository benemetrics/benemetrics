import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { retentionDAO, type TtlUnit } from "clickhouse";
import { setBucketTtl } from "../../s3-ttl";

const MAX_AMOUNT = 1200;

export const settingsRoutes = new Elysia({ prefix: "/settings" })
  .get("/events-ttl", async () => ({
    events: await retentionDAO.read(),
  }))
  .put(
    "/events-ttl",
    async ({ body }) => {
      if (
        !Number.isInteger(body.amount) ||
        body.amount < 0 ||
        body.amount > MAX_AMOUNT
      ) {
        return status(400, {
          error: `"amount" must be an integer between 0 and ${MAX_AMOUNT}`,
        });
      }
      const unit = body.unit as TtlUnit;
      // ClickHouse is the source of truth; S3 follows best-effort and its
      // failure is reported so the UI can warn without failing the save.
      const events = await retentionDAO.set(body.amount, unit);
      return { events, s3Error: (await setBucketTtl(body.amount, unit)).error };
    },
    {
      body: arktype({
        amount: "number",
        unit: "'day' | 'week' | 'month' | 'year'",
      }),
    },
  );
