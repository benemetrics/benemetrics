import { Elysia } from "elysia";
import { aiModel } from "../../ai";

export const aiRoutes = new Elysia({ name: "ai-routes" }).get("/ai", () => ({
  model: aiModel(),
}));
