import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { segmentDAO } from "db/dao/feature-flags/segments";
import {
  flagStatusSchema,
  flagTypeSchema,
  flagVariantSchema,
  targetingRuleSchema,
} from "shared/feature-flags";
import { featureFlagDAO, InvalidSegmentError } from "db/dao/feature-flags";
import { pages } from "db/dao/cursor";
import type { ProjectScoped } from "./projects";
import {
  assertTargetingRules,
  assertValue,
  assertVariants,
  resolveSegments,
} from "../../domain/flag-validation";
import { computeResults } from "../../domain/flag-stats";
import { assertFound, cursorQuery } from "../../domain/route-schemas";
import { FLAG_CHANGE_SUBJECT, nats } from "../../nats";
import { evaluateFlag, matchedSegmentIds } from "../../domain/flag-evaluation";

// "+": "ignore" keeps the parent's projectId: ArkType cannot delete keys from
// Bun's non-configurable router params.
const idParams = arktype({ "+": "ignore", id: "string.uuid" });

export const segmentRoutes = new Elysia<
  "/feature-flags/segments",
  ProjectScoped
>({ prefix: "/feature-flags/segments" })
  .post(
    "/",
    async ({ body, project }) => {
      assertTargetingRules(body.rules);
      // A project deleted after the access check: 404.
      return await assertFound(
        segmentDAO.create({ ...body, projectId: project.id }),
      );
    },
    {
      body: arktype({
        name: "string >= 1",
        description: "string?",
        match: "'all' | 'any'?",
        rules: targetingRuleSchema.array(),
      }),
    },
  )
  .get(
    "/",
    ({ query, project }) =>
      segmentDAO.list({
        projectId: project.id,
        cursor: query.cursor,
        limit: query.limit,
      }),
    { query: cursorQuery },
  )
  .group("/:id", { params: idParams }, (group) =>
    group
      .resolve(async ({ params: { id }, project }) => {
        const segment = await assertFound(segmentDAO.findById(id));
        if (segment.projectId !== project.id) return status(404, "");
        return { segment };
      })
      .patch(
        "/",
        async ({ segment, body }) => {
          if (body.rules !== undefined) assertTargetingRules(body.rules);
          const updated = await assertFound(
            segmentDAO.update(segment.id, body),
          );
          if (body.rules !== undefined || body.match !== undefined)
            await nats.publish(FLAG_CHANGE_SUBJECT);
          return updated;
        },
        {
          body: arktype({
            name: "string >= 1?",
            description: "string?",
            match: "'all' | 'any'?",
            rules: targetingRuleSchema.array().optional(),
          }),
        },
      ),
  )
  .delete(
    "/:id",
    async ({ params: { id }, project }) => {
      // A segment of another project, or a missing one, is a no-op 200.
      await segmentDAO.delete(id, project.id);
      await nats.publish(FLAG_CHANGE_SUBJECT);
    },
    { params: idParams },
  );

const variantsSchema = flagVariantSchema.array().optional();

// Removed surfaces fail loudly instead of being silently dropped: audience
// rules live on groups, the key is the identity, and variant weights carry
// exposure. Other undeclared keys (id, key, type on PATCH) are ignored.
const removedFields = {
  "targetingRules?": "never",
  "name?": "never",
  "rolloutPercentage?": "never",
} as const;

export const featureFlagRoutes = new Elysia<"/feature-flags", ProjectScoped>({
  prefix: "/feature-flags",
})
  .post(
    "/",
    async ({ body, project }) => {
      const variants = body.variants ?? [];
      assertVariants(variants, body.type);
      assertValue(body.type, body.value);
      // A project deleted after the access check: 404.
      const created = await assertFound(
        featureFlagDAO
          .create({
            ...body,
            projectId: project.id,
            value: String(body.value),
            variants,
          })
          .catch((error: unknown) => {
            if (error instanceof InvalidSegmentError)
              throw status(400, { error: error.message });
            throw error;
          }),
      );
      await nats.publish(FLAG_CHANGE_SUBJECT);
      return created;
    },
    {
      body: arktype({
        key: /^[^\s/]+$/,
        description: "string?",
        type: flagTypeSchema,
        value: "string | number | boolean",
        variants: variantsSchema,
        segments: "string.uuid[]?",
        primaryMetric: "string >= 1?",
        ...removedFields,
      }),
    },
  )
  .get(
    "/",
    ({ query, project }) =>
      featureFlagDAO.list({
        cursor: query.cursor,
        limit: query.limit,
        status: query.status,
        type: query.type,
        search: query.search,
        projectId: project.id,
      }),
    {
      query: arktype({
        cursor: "string?",
        limit: "string.integer.parse?",
        "status?": flagStatusSchema,
        "type?": flagTypeSchema,
        search: "string?",
      }),
    },
  )
  // Every flag's results, a page of flags at a time.
  .get("/results", async ({ project }) => {
    const results = {};
    for await (const flags of pages((after) =>
      featureFlagDAO.listForScope(project.id, after),
    ))
      Object.assign(results, await computeResults(flags));
    return results;
  })
  .group("/:id", { params: idParams }, (group) =>
    group
      .resolve(async ({ params: { id }, project }) => {
        const flag = await assertFound(featureFlagDAO.findById(id));
        if (flag.projectId !== project.id) return status(404, "");
        return { flag };
      })
      .patch(
        "/",
        async ({ flag, body }) => {
          const updated = await assertFound(
            featureFlagDAO.updateMerged(flag.id, async (current, tx) => {
              if (body.variants !== undefined)
                assertVariants(body.variants, current.type);
              if (body.value !== undefined)
                assertValue(current.type, body.value);
              const { value, segments, ...rest } = body;
              return {
                ...rest,
                ...(value !== undefined ? { value: String(value) } : {}),
                ...(segments !== undefined
                  ? {
                      segments: await resolveSegments(
                        current.projectId,
                        segments,
                        tx,
                      ),
                    }
                  : {}),
              };
            }),
          );
          await nats.publish(FLAG_CHANGE_SUBJECT);
          return updated;
        },
        {
          body: arktype({
            description: "string?",
            value: "(string | number | boolean)?",
            variants: variantsSchema,
            segments: "string.uuid[]?",
            primaryMetric: "string >= 1?",
            ...removedFields,
          }),
        },
      )
      .post(
        "/status",
        async ({ flag, body }) => {
          const updated = await assertFound(
            featureFlagDAO.updateMerged(flag.id, (current) => {
              if (current.status === "archived" && body.status !== "archived") {
                throw status(400, {
                  error: "Archived flags cannot change status",
                });
              }
              return { status: body.status };
            }),
          );
          await nats.publish(FLAG_CHANGE_SUBJECT);
          return updated;
        },
        {
          body: arktype({ status: flagStatusSchema }),
        },
      )
      // A preview shows what the flag would serve once active, so status is
      // ignored. It never logs an exposure.
      .post(
        "/dry-run",
        async ({ flag, body }) => {
          if (body.variants !== undefined)
            assertVariants(body.variants, flag.type);
          const targetingKey = body.targetingKey ?? "";
          const result = evaluateFlag(
            {
              ...flag,
              variants: body.variants ?? flag.variants,
              segments:
                body.segments !== undefined
                  ? await resolveSegments(flag.projectId, body.segments)
                  : flag.segments,
            },
            targetingKey,
            await matchedSegmentIds(flag.projectId, targetingKey, body.context),
          );
          return {
            key: flag.key,
            variant: result.variantKey,
            value: result.value,
            reason: result.reason,
          };
        },
        {
          body: arktype({
            targetingKey: "string?",
            context: "Record<string, unknown>?",
            variants: variantsSchema,
            segments: "string.uuid[]?",
            ...removedFields,
          }),
        },
      )
      .post("/promote", async ({ flag, body }) => {
        const rawKey = (body as { key?: unknown } | undefined)?.key;
        if (rawKey !== undefined && typeof rawKey !== "string")
          throw status(400, { error: "Promote key must be a string" });
        // Stats come from ClickHouse, so they are read before taking the
        // row lock. The UI passes the winner it displays; omitted means the
        // backend recommendation. Either way the key must be a significant
        // arm, so the banner and the action agree.
        const results = (await computeResults([flag]))[flag.id];
        const winnerKey = rawKey ?? results?.recommendation.winner;
        const noWinner = status(400, {
          error: "No significant winner to promote yet",
        });
        if (!results?.variants.find((v) => v.key === winnerKey)?.isSignificant)
          throw noWinner;
        const updated = await assertFound(
          featureFlagDAO.updateMerged(flag.id, (current) => {
            const winner = current.variants.find((v) => v.key === winnerKey);
            if (!winner) throw noWinner;
            return {
              variants: current.variants.map((variant) => ({
                ...variant,
                weight: 0,
              })),
              value:
                typeof winner.value === "string"
                  ? winner.value
                  : (JSON.stringify(winner.value) ?? ""),
            };
          }),
        );
        await nats.publish(FLAG_CHANGE_SUBJECT);
        return updated;
      }),
  )
  .delete(
    "/:id",
    async ({ params: { id }, project }) => {
      // A flag of another project, or a missing one, is a no-op 200.
      const current = await featureFlagDAO.findById(id);
      if (current?.projectId === project.id) {
        // Removing a served flag would make SDKs get FLAG_NOT_FOUND; live
        // flags are retired by archiving.
        if (current.status !== "draft")
          throw status(400, { error: "Only draft flags can be deleted" });
      }
      await featureFlagDAO.delete(id, project.id);
      await nats.publish(FLAG_CHANGE_SUBJECT);
    },
    {
      params: idParams,
    },
  );
