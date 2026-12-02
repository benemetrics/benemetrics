import { Elysia, sse, status } from "elysia";
import { type as arktype } from "arktype";
import { cron } from "@elysia/cron";
import { FLAG_CHANGE_SUBJECT, FLAG_PING, nats } from "../nats";
import { assertFound } from "../domain/route-schemas";
import { featureFlagDAO } from "db/dao/feature-flags";
import { flagExposureDAO } from "clickhouse/dao/flag-exposures";
import { flagMetricDAO } from "clickhouse/dao/flag-metrics";
import { evaluationScope } from "../auth";
import {
  evaluateFlag,
  evaluateMany,
  matchedSegmentIds,
} from "../domain/flag-evaluation";

export const openFeatureRoutes = new Elysia({ prefix: "/ofrep/v1" })
  .use(
    cron({
      name: "heartbeat",
      pattern: "*/20 * * * * *",
      run() {
        // A cron outlives a closed connection (shutdown, or a test file's
        // teardown); publishing on it throws.
        if (!nats.isClosed()) nats.publish(FLAG_PING);
      },
    }),
  )
  .post(
    "/evaluate/flags/:key",
    async ({ params: { key }, body, request }) => {
      const { projectId } = await evaluationScope(request);
      const row = await featureFlagDAO.findByKeyForScope(key, projectId);
      if (!row) {
        return Response.json(
          {
            key,
            errorCode: "FLAG_NOT_FOUND",
            errorDetails: `Flag '${key}' was not found`,
          },
          { status: 404 },
        );
      }
      const context = body.context ?? {};
      const targetingKey =
        typeof context.targetingKey === "string" ? context.targetingKey : "";
      const [entry] = await evaluateMany(
        [row],
        targetingKey,
        await matchedSegmentIds(projectId, targetingKey, context),
      );
      return entry;
    },
    {
      params: arktype({ key: "string >= 1" }),
      body: arktype({ context: "Record<string, unknown>?" }),
    },
  )
  .post(
    "/evaluate/flags",
    async ({ body, request, set, query }) => {
      const { projectId, publicKey } = await evaluationScope(request);
      const context = body.context;
      const targetingKey =
        typeof context?.targetingKey === "string" ? context.targetingKey : "";
      const etag = await featureFlagDAO.configVersion(projectId);
      set.headers["ETag"] = etag;
      if (
        (query.flagConfigEtag ?? request.headers.get("If-None-Match"))
          ?.split(",")
          .some((candidate) => candidate.trim().replace(/^W\//, "") === etag)
      ) {
        set.status = 304;
        return;
      }
      const [rows, matched] = await Promise.all([
        featureFlagDAO.listForScope(projectId),
        matchedSegmentIds(projectId, targetingKey, context),
      ]);
      const flags = await evaluateMany(rows, targetingKey, matched);
      set.headers["Cache-Control"] = "no-cache";
      const events = new URL("/ofrep/v1/events", request.url);
      events.searchParams.set("sentry_key", publicKey);
      return {
        flags,
        metadata: { version: etag },
        eventStreams: [
          {
            type: "sse",
            url: events.toString(),
            inactivityDelaySec: 120,
          },
        ],
      };
    },
    {
      query: arktype({
        flagConfigEtag: "string?",
      }),
      body: arktype({ context: "Record<string, unknown>?" }),
    },
  )
  .get(
    "/events",
    async function* ({ request }) {
      const { projectId } = await evaluationScope(request);
      const pingSub = nats.subscribe(FLAG_PING);
      const changeSub = nats.subscribe(FLAG_CHANGE_SUBJECT);
      // Both subscriptions run concurrently: PING is the keepalive (every
      // 20s), FLAG_CHANGE_SUBJECT fires on every flag mutation. Whichever
      // message arrives first is yielded; the loop never exits.
      // Unsubscribe on the way out so a disconnected client leaves no
      // server-side subscription behind.
      try {
        const pings = pingSub[Symbol.asyncIterator]();
        const changes = changeSub[Symbol.asyncIterator]();
        let pingNext = pings.next();
        let changeNext = changes.next();
        for (;;) {
          const winner = await Promise.race([
            pingNext.then((result) => ({ kind: "ping" as const, result })),
            changeNext.then((result) => ({ kind: "change" as const, result })),
          ]);
          if (winner.kind === "ping") {
            if (winner.result.done) break;
            if (!(await evaluationScope(request).catch(() => null))) break;
            pingNext = pings.next();
            yield sse({ event: "message", data: { type: "ping" } });
          } else {
            if (winner.result.done) break;
            changeNext = changes.next();
            yield sse({
              event: "message",
              data: {
                type: "refetchEvaluation",
                etag: await featureFlagDAO.configVersion(projectId),
              },
            });
          }
        }
      } finally {
        pingSub.unsubscribe();
        changeSub.unsubscribe();
      }
    },
    {},
  );

export const trackRoutes = new Elysia({ prefix: "/benemetrics/flags" }).post(
  "/track",
  async ({ body, request }) => {
    const { projectId } = await evaluationScope(request);
    const flag = await assertFound(
      featureFlagDAO.findByKeyForScope(body.flagKey, projectId),
    );
    if (flag.status !== "active") {
      return status(400, {
        error: `Flag '${body.flagKey}' is not active.`,
      });
    }
    // Stateless attribution: recompute the current bucket for this user. The
    // client never sends the variant key, and the server keeps no sticky
    // state — the conversion lands on whatever the user would be served now.
    // The evaluation is logged as an exposure so a convert-without-evaluate
    // still counts a denominator.
    const result = evaluateFlag(
      flag,
      body.userId,
      await matchedSegmentIds(projectId, body.userId, body.context),
    );
    const recordedAt = new Date().toISOString();
    await Promise.all([
      flagExposureDAO.record([
        {
          projectId,
          flagId: flag.id,
          variantKey: result.variantKey,
          userId: body.userId,
          recordedAt,
        },
      ]),
      flagMetricDAO.record({
        projectId,
        flagId: flag.id,
        variantKey: result.variantKey,
        userId: body.userId,
        metricName: body.metric,
        value: body.value ?? 1,
        recordedAt,
      }),
    ]);
    return {
      success: true,
      flagKey: body.flagKey,
      variantKey: result.variantKey,
    };
  },
  {
    body: arktype({
      flagKey: "string",
      userId: "string",
      metric: "string",
      value: "number?",
      context: "Record<string, unknown>?",
    }),
  },
);
