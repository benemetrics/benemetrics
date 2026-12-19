import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { alertConnectionDAO } from "db/dao/alerts/connections";
import { violatedConstraint } from "db/pg-errors";
import {
  alertConnectionKeys,
  connectionComplete,
  requiredConnection,
} from "shared/alert-connections";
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
  .get("/", { query: cursorQuery }, ({ query }) => alertConnectionDAO.list(query))
  .post(
    "/",
    { body: arktype({ name: displayName, type: connectionType, ...fields }) },
    ({ body }) => {
      const { type, config = {}, secrets = {} } = body;
      if (!knownKeys(type, config, secrets) || !connectionComplete(type, { ...config, ...secrets }))
        return status(400, rejected);
      return alertConnectionDAO.create({ name: body.name, type, config, secrets });
    },
  )
  .patch(
    "/:id",
    {
      params: idParams,
      body: arktype({ type: connectionType, "name?": displayName, ...fields }),
    },
    ({ params: { id }, body: { type, ...data } }) => {
      const cleared = Object.entries({ ...data.config, ...data.secrets }).filter(
        ([, value]) => value === "",
      );
      if (
        !knownKeys(type, data.config, data.secrets) ||
        cleared.some(([key]) => requiredConnection[type].flat().includes(key))
      )
        return status(400, rejected);
      return assertFound(alertConnectionDAO.update(id, type, data));
    },
  )
  .delete("/:id", { params: idParams }, async ({ params: { id } }) => {
    try {
      await alertConnectionDAO.delete(id);
    } catch (err) {
      if (violatedConstraint(err, "23001"))
        return status(409, { error: "Connection is used by channels" });
      throw err;
    }
  });
