import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { metricCardDAO } from "db/dao/metric-cards";
import { cardFormats, cardSummaries } from "shared/metric-cards";
import { assertFound, displayName } from "../../domain/route-schemas";
import type { AppScoped } from "./apps";

const card = arktype({
  label: displayName,
  metric: arktype("string.trim").to("0 < string <= 200"),
  "dimension?": "string <= 200 | null",
  summary: arktype.enumerated(...cardSummaries),
  format: arktype.enumerated(...cardFormats),
  "suffix?": "string <= 20",
});

const cardParams = arktype({
  "+": "ignore",
  appId: "string.uuid",
  cardId: "string.uuid",
});

// The app's Performance tab cards. Not paged: an app holds at most 12.
export const metricCardRoutes = new Elysia<"/metric-cards", AppScoped>({
  prefix: "/metric-cards",
})
  .get("/", ({ app }) => metricCardDAO.list(app.id))
  .post(
    "/",
    async ({ app, body }) =>
      (await metricCardDAO.create(app.id, {
        ...body,
        dimension: body.dimension ?? null,
        suffix: body.suffix ?? "",
      })) ?? status(409, { error: "An app has at most 12 metric cards" }),
    { body: card.onUndeclaredKey("reject") },
  )
  .post("/reset", ({ app }) => metricCardDAO.reset(app.id))
  .patch(
    "/:cardId",
    ({ app, params: { cardId }, body }) =>
      assertFound(metricCardDAO.update(app.id, cardId, body)),
    {
      params: cardParams,
      body: card
        .partial()
        .merge({ "position?": "number" })
        .onUndeclaredKey("reject"),
    },
  )
  .delete(
    "/:cardId",
    async ({ app, params: { cardId } }) => {
      await metricCardDAO.delete(app.id, cardId);
    },
    { params: cardParams },
  );
