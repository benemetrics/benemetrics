import { Elysia, status } from "elysia";
import { appAiSettingsDAO } from "db/dao/ai/settings";
import { aiSettingsSchema } from "shared/ai";
import type { AppScoped } from "./apps";

export const aiSettingsRoutes = new Elysia<"/ai-settings", AppScoped>({
  prefix: "/ai-settings",
})
  .get("/", ({ app }) => appAiSettingsDAO.find(app.id))
  .put(
    "/",
    async ({ app, body }) =>
      (await appAiSettingsDAO.set(app.id, body)) ?? status(404, ""),
    { body: aiSettingsSchema },
  );
