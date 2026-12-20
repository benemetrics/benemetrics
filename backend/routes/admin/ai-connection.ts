import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { aiConnectionDAO } from "db/dao/ai/connection";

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
  .delete("/", async () => {
    await aiConnectionDAO.delete();
  });
