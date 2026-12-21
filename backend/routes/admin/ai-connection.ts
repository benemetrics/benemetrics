import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { aiConnectionDAO } from "db/dao/ai/connection";
import { appDAO } from "db/dao/apps";
import { trackingDsn } from "../../ai-tracking";
import { cached, keys } from "../../cache";
import { catalog } from "../../models-dev";

const connectionSchema = arktype({
  baseUrl: "string",
  model: "string",
  "apiKey?": "string",
}).onUndeclaredKey("reject");

const validUrl = (value: string) => URL.canParse(value) && /^https?:$/.test(new URL(value).protocol);

export const aiConnectionRoutes = new Elysia({ prefix: "/settings/ai" })
  .get("/", async () => (await aiConnectionDAO.find()) ?? { baseUrl: "", model: "", keyConfigured: false })
  .put(
    "/",
    ({ body }) => {
      const baseUrl = body.baseUrl.trim();
      const model = body.model.trim();
      return !validUrl(baseUrl) || !model
        ? status(400, { error: "An http(s) base URL and a model are required" })
        : aiConnectionDAO.set({ ...body, baseUrl, model });
    },
    { body: connectionSchema },
  )
  .get("/providers", async () => (await catalog.providers()) ?? status(503, { error: "The model catalog is unavailable" }))
  .get("/providers/:providerId/models", async ({ params }) => (await catalog.models(params.providerId)) ?? status(404, { error: "No such provider" }))
  .get("/tracking", async () => {
    const dsn = trackingDsn();
    const { app } = dsn
      ? await cached(keys.apps.byPublicKey(dsn.key), { app: () => appDAO.findByPublicKey(dsn.key) })
      : { app: undefined };
    return app ? { projectId: app.projectId, appId: app.id } : status(404, "");
  })
  .delete("/", async () => {
    await aiConnectionDAO.delete();
  });
