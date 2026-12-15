import { Elysia, sse, status } from "elysia";
import { type as arktype } from "arktype";
import { env } from "bun";
import { metrics, nats, TOPICS } from "../../nats";
import type { FlagExposureEvent } from "clickhouse/schema/flag-exposures";
import type { FlagMetricEvent } from "clickhouse/schema/flag-metrics";
import { authorizedApp } from "../../auth";
import { assertFound } from "../../domain/route-schemas";
import {
  evaluateFlag,
  evaluateMany,
  flagConfig,
  matchedSegmentIds,
} from "../../domain/flag-evaluation";

export const openFeatureRoutes = new Elysia({ prefix: "/ofrep/v1" })
  .resolve(authorizedApp)
  .post(
    "/evaluate/flags/:key",
    async ({ params: { key }, body, app: { projectId } }) => {
      const { flags, segments } = await flagConfig(projectId);
      const row = flags.find((flag) => flag.key === key);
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
      // Only the flag's own segments can change its result.
      const [entry] = evaluateMany(
        [row],
        targetingKey,
        matchedSegmentIds(
          segments.filter((segment) => row.segments.includes(segment.id)),
          targetingKey,
          context,
        ),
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
    async ({ body, request, set, query, app: { projectId, publicKey } }) => {
      const context = body.context;
      const targetingKey =
        typeof context?.targetingKey === "string" ? context.targetingKey : "";
      const { flags: rows, segments, etag } = await flagConfig(projectId);
      set.headers["ETag"] = etag;
      if (
        (query.flagConfigEtag ?? request.headers.get("If-None-Match"))
          ?.split(",")
          .some((candidate) => candidate.trim().replace(/^W\//, "") === etag)
      ) {
        set.status = 304;
        return;
      }
      const flags = evaluateMany(
        rows,
        targetingKey,
        matchedSegmentIds(segments, targetingKey, context),
      );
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
    async function* ({ request, app: { projectId } }) {
      // Two sources feed one queue that the loop drains in order: this
      // stream's own keepalive timer, and the project's change messages,
      // which carry the new ETag. The keepalive is local: it keeps this
      // connection alive and re-checks the key, so it needs no broker and
      // ticks once per stream whatever the replica count. A null ends the
      // stream: the change subscription closed (NATS shutdown), so the
      // client reconnects instead of waiting for changes that never come.
      type Event =
        { type: "ping" } | { type: "refetchEvaluation"; etag: string };
      const queue: (Event | null)[] = [];
      let wake = () => {};
      const push = (event: Event | null) => {
        queue.push(event);
        wake();
      };
      const timer = setInterval(
        () => push({ type: "ping" }),
        Number(env.OFREP_PING_INTERVAL_MS ?? 20_000),
      );
      const changes = nats.subscribe(`${TOPICS.FLAGS_CHANGED}.${projectId}`);
      void (async () => {
        try {
          for await (const message of changes)
            push({ type: "refetchEvaluation", etag: message.string() });
        } catch (error) {
          console.error("[ofrep] Flag change subscription failed:", error);
        } finally {
          push(null);
        }
      })();
      // Unsubscribe on the way out so a disconnected client leaves no
      // server-side subscription behind.
      try {
        for (;;) {
          if (queue.length === 0)
            await new Promise<void>((resolve) => (wake = resolve));
          const event = queue.shift();
          if (!event) break;
          if (
            event.type === "ping" &&
            !(await authorizedApp({ request }).catch(() => null))
          )
            break;
          yield sse({ event: "message", data: event });
        }
      } finally {
        clearInterval(timer);
        changes.unsubscribe();
      }
    },
    {},
  );

export const trackRoutes = new Elysia({ prefix: "/benemetrics/flags" })
  .resolve(authorizedApp)
  .post(
    "/track",
    async ({ body, app: { projectId } }) => {
      const { flags, segments } = await flagConfig(projectId);
      const flag = await assertFound(
        flags.find((row) => row.key === body.flagKey),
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
        matchedSegmentIds(
          segments.filter((segment) => flag.segments.includes(segment.id)),
          body.userId,
          body.context,
        ),
      );
      const exposure = {
        projectId,
        flagId: flag.id,
        measurementVersion: flag.measurementVersion,
        variantKey: result.variantKey,
        userId: body.userId,
      } satisfies FlagExposureEvent;
      await Promise.all([metrics.push(TOPICS.FLAG_EXPOSURES, exposure), metrics.push(TOPICS.FLAG_METRICS, {
        ...exposure,
        metricName: body.metric,
        value: body.value ?? 1,
      } satisfies FlagMetricEvent)]);
      return {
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
