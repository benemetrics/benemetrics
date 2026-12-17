import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { alertConnectionDAO } from "db/dao/alerts/connections";
import { violatedConstraint } from "db/pg-errors";
import { alertConnectionKeys, connectionComplete } from "shared/alert-connections";
import type { AlertChannelType } from "../../protocol/alerting";
import { assertFound, cursorQuery, displayName, idParams } from "../../domain/route-schemas";

const connectionType =
  "'email' | 'webhook' | 'slack' | 'rocketchat' | 'pagerduty' | 'opsgenie' | 'msteams' | 'victorops'";
const fields = {
  "config?": "Record<string, unknown>",
  "secrets?": "Record<string, unknown>",
} as const;
const rejected = { error: "Missing or unknown connection fields" };

const knownKeys = (type: AlertChannelType, config = {}, secrets = {}) =>
  Object.keys(config).every((key) => alertConnectionKeys[type].config.includes(key)) &&
  Object.keys(secrets).every((key) => alertConnectionKeys[type].secrets.includes(key));

export const alertConnectionRoutes = new Elysia({ prefix: "/settings/alert-connections" })
  .get("/", ({ query }) => alertConnectionDAO.list(query), { query: cursorQuery })
  .post(
    "/",
    ({ body }) => {
      const { type, config = {}, secrets = {} } = body;
      if (!knownKeys(type, config, secrets) || !connectionComplete(type, { ...config, ...secrets }))
        return status(400, rejected);
      return alertConnectionDAO.create({ name: body.name, type, config, secrets });
    },
    { body: arktype({ name: displayName, type: connectionType, ...fields }) },
  )
  .patch(
    "/:id",
    ({ params: { id }, body: { type, ...data } }) => {
      const keys = alertConnectionKeys[type];
      const stored = Object.fromEntries([...keys.config, ...keys.secrets].map((key) => [key, "x"]));
      const cleared = Object.entries({ ...data.config, ...data.secrets }).filter(([, value]) => value === "");
      if (!knownKeys(type, data.config, data.secrets) || !connectionComplete(type, { ...stored, ...Object.fromEntries(cleared) }))
        return status(400, rejected);
      return assertFound(alertConnectionDAO.update(id, type, data));
    },
    {
      params: idParams,
      body: arktype({ type: connectionType, "name?": displayName, ...fields }),
    },
  )
  .delete(
    "/:id",
    async ({ params: { id } }) => {
      try {
        await alertConnectionDAO.delete(id);
      } catch (err) {
        if (violatedConstraint(err, "23001")) return status(409, { error: "Connection is used by channels" });
        throw err;
      }
    },
    { params: idParams },
  );
