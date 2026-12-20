import { Elysia, status } from "elysia";
import { appAiSettingsDAO } from "db/dao/ai/settings";
import { type as arktype } from "arktype";
import { validAiSettings } from "shared/ai";
import type { AppScoped } from "./apps";

const aiSettingsSchema = arktype({
  dailyLimit: "number | null",
  autoMinRate: "number | null",
  repoUrl: "string | null",
  repoBranch: "string | null",
  sendSource: "boolean",
})
  .narrow((settings, ctx) => validAiSettings(settings) || ctx.mustBe("a valid daily limit, event rate, repository URL and branch"))
  .onUndeclaredKey("reject");

export const aiSettingsRoutes = new Elysia<"/ai-settings", AppScoped>({
  prefix: "/ai-settings",
})
  .get("/", ({ app }) => appAiSettingsDAO.find(app.id))
  .put(
    "/",
    async ({ access, app, body }) => {
      if (!access.isAdmin) return status(403, { error: "Admin access required" });
      return (await appAiSettingsDAO.set(app.id, body)) ?? status(404, "");
    },
    { body: aiSettingsSchema },
  );
