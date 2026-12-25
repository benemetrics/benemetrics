import { Elysia, ElysiaCustomStatusResponse } from "elysia";
import { violatedConstraint } from "db/pg-errors";
import { publicCors } from "./cors";
import { observability } from "./observability";
import { requestTracing } from "./request-tracing";
import { ChannelInputError } from "db/dao/alerts/rules";
import { NatsPayloadTooLargeError, NatsPublishError } from "./nats-bucket";

// Tracing, CORS, /livez and the error mapping, shared by the main API and the
// ingest API. The mapping is global, so it also answers for the routes of the
// app that uses it after this plugin.
export const base = new Elysia({ name: "base" })
  .use(requestTracing(observability))
  .use(publicCors)
  .get("/livez", () => new Response(null, { status: 200 }))
  .onError({ as: "global" }, ({ code, error, set }) => {
    if (error instanceof NatsPayloadTooLargeError) {
      set.status = 413;
      return { error: "Telemetry message exceeds the broker limit" };
    }
    if (error instanceof NatsPublishError) {
      observability.report(error);
      set.status = 503;
      return { error: "Telemetry temporarily unavailable" };
    }
    if (error instanceof ElysiaCustomStatusResponse) {
      if (Number(error.code) >= 500) observability.report(error);
      set.status = error.code;
      return error.response;
    }
    if (error instanceof ChannelInputError) {
      set.status = 400;
      return { error: error.message };
    }
    if (code === "VALIDATION") {
      set.status = 400;
      return { error: "Invalid request", details: error };
    }
    // A body that does not parse as its content type (e.g. malformed JSON).
    if (code === "PARSE") {
      set.status = 400;
      return { error: "Invalid request body" };
    }
    if (code === "NOT_FOUND") {
      set.status = 404;
      return { error: "Not found" };
    }
    // An empty update (e.g. PATCH with `{}`) reaches Drizzle's `.set({})`,
    // which throws "No values to set" client-side. That is a bad request,
    // not a server failure.
    if (error instanceof Error && error.message === "No values to set") {
      set.status = 400;
      return { error: "No fields to update" };
    }
    const constraint = violatedConstraint(error, "23505");
    if (constraint) {
      console.error(`[CONFLICT] unique constraint violated: ${constraint}`);
      set.status = 409;
      return {
        error: `A resource with the same unique key already exists (${constraint})`,
      };
    }
    if (violatedConstraint(error, "23514") === "apps_allowed_origins_frontend") {
      set.status = 400;
      return { error: "Only frontend apps have allowed origins" };
    }
    const foreignKey = violatedConstraint(error, "23503");
    if (foreignKey) {
      console.error(`[CONFLICT] foreign key violated: ${foreignKey}`);
      set.status = 409;
      return { error: `Foreign key violated (${foreignKey})` };
    }
    console.error(
      `[${code}] ${error instanceof Error ? error.message : String(error)}`,
    );
    observability.report(error);
    set.status = 500;
    return { error: "Internal Server Error" };
  });
