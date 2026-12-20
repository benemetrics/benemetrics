import { Elysia } from "elysia";
import { aiConnectionDAO } from "db/dao/ai/connection";

export const aiRoutes = new Elysia({ name: "ai-routes" }).get("/ai", async () => ({
  model: (await aiConnectionDAO.find())?.model ?? null,
}));
