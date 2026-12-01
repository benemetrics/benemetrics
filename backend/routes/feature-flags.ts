import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { segmentDAO } from "db/dao/feature-flags/segments";
import {
  flagStatusSchema,
  flagTypeSchema,
  flagVariantSchema,
  targetingRuleSchema,
} from "shared/feature-flags";
import { featureFlagDAO } from "db/dao/feature-flags";
import { assertInScope, assertWritable, withPermissions } from "../auth";
import {
  assertTargetingRules,
  assertValue,
  assertVariants,
  resolveSegments,
} from "../domain/flag-validation";
import { computeResults } from "../domain/flag-stats";
import { assertFound, idParams } from "../domain/route-schemas";
import { FLAG_CHANGE_SUBJECT, nats } from "../nats";
import { evaluateFlag, matchedSegmentIds } from "../domain/flag-evaluation";

export const segmentRoutes = new Elysia({
  prefix: "/feature-flags/segments",
})
  // The guard is declared here (not only on the group in index.ts) so the
  // module typechecks standalone; application stays single thanks to the
  // guard's idempotence.
  .use(withPermissions)
  .post(
    "/",
    async ({ body, perms }) => {
      assertInScope(body.projectId, perms.projectIds);
      assertWritable(body.projectId, perms.writableProjectIds);
      assertTargetingRules(body.rules);
      return await segmentDAO.create(body);
    },
    {
      body: arktype({
        projectId: "string.uuid",
        name: "string >= 1",
        description: "string?",
        match: "'all' | 'any'?",
        rules: targetingRuleSchema.array(),
      }),
    },
  )
  .get(
    "/",
    async ({ query, perms: { projectIds } }) => {
      const projectId = query.projectId ?? null;
      if (projectId) assertInScope(projectId, projectIds);
      return await segmentDAO.list({
        projectId,
        projectIds,
        cursor: query.cursor,
        limit: query.limit,
      });
    },
    {
      query: arktype({
        projectId: "string.uuid?",
        cursor: "string?",
        limit: "string.integer.parse?",
      }),
    },
  )
  .group("/:id", { params: idParams }, (group) =>
    group
      .resolve(async ({ params: { id }, perms: { projectIds } }) => {
        const segment = await assertFound(segmentDAO.findById(id));
        if (!projectIds.includes(segment.projectId)) return status(404, "");
        return { segment };
      })
      .patch(
        "/",
        async ({ segment, body, perms }) => {
          assertWritable(segment.projectId, perms.writableProjectIds);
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
    async ({ params: { id }, perms }) => {
      const current = await segmentDAO.findById(id);
      if (current) {
        assertInScope(current.projectId, perms.projectIds);
        assertWritable(current.projectId, perms.writableProjectIds);
      }
      await segmentDAO.delete(id, perms.writableProjectIds);
      await nats.publish(FLAG_CHANGE_SUBJECT);
      return { success: true };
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

export const featureFlagRoutes = new Elysia({
  prefix: "/feature-flags",
})
  // The guard is declared here (not only on the group in index.ts) so the
  // module typechecks standalone; application stays single thanks to the
  // guard's idempotence.
  .use(withPermissions)
  .post(
    "/",
    async ({ body, perms }) => {
      assertInScope(body.projectId, perms.projectIds);
      assertWritable(body.projectId, perms.writableProjectIds);
      const variants = body.variants ?? [];
      assertVariants(variants, body.type);
      assertValue(body.type, body.value);
      const created = await featureFlagDAO.create({
        ...body,
        value: String(body.value),
        variants,
        segments: await resolveSegments(body.projectId, body.segments),
      });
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
        projectId: "string.uuid",
        ...removedFields,
      }),
    },
  )
  .get(
    "/",
    async ({ query, perms: { projectIds } }) => {
      const projectId = query.projectId ?? null;
      if (projectId) assertInScope(projectId, projectIds);
      return await featureFlagDAO.list({
        cursor: query.cursor,
        limit: query.limit,
        status: query.status,
        type: query.type,
        search: query.search,
        projectId,
        projectIds,
      });
    },
    {
      query: arktype({
        cursor: "string?",
        limit: "string.integer.parse?",
        "status?": flagStatusSchema,
        "type?": flagTypeSchema,
        search: "string?",
        projectId: "string.uuid?",
      }),
    },
  )
  .get(
    "/results",
    async ({ query, perms: { projectIds } }) => {
      assertInScope(query.projectId, projectIds);
      return await computeResults(
        await featureFlagDAO.listForScope(query.projectId),
      );
    },
    {
      query: arktype({
        projectId: "string.uuid",
      }),
    },
  )
  .group("/:id", { params: idParams }, (group) =>
    group
      .resolve(async ({ params: { id }, perms: { projectIds } }) => {
        const flag = await assertFound(featureFlagDAO.findById(id));
        if (!projectIds.includes(flag.projectId)) return status(404, "");
        return { flag };
      })
      .patch(
        "/",
        async ({ flag, body, perms }) => {
          assertWritable(flag.projectId, perms.writableProjectIds);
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
        async ({ flag, body, perms }) => {
          assertWritable(flag.projectId, perms.writableProjectIds);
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
        async ({ flag, body, perms }) => {
          assertWritable(flag.projectId, perms.writableProjectIds);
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
      .post("/promote", async ({ flag, body, perms }) => {
        assertWritable(flag.projectId, perms.writableProjectIds);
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
    async ({ params: { id }, perms }) => {
      const current = await featureFlagDAO.findById(id);
      if (current) {
        assertInScope(current.projectId, perms.projectIds);
        assertWritable(current.projectId, perms.writableProjectIds);
        // Removing a served flag would make SDKs get FLAG_NOT_FOUND; live
        // flags are retired by archiving.
        if (current.status !== "draft")
          throw status(400, { error: "Only draft flags can be deleted" });
      }
      await featureFlagDAO.delete(id, perms.writableProjectIds);
      await nats.publish(FLAG_CHANGE_SUBJECT);
      return { success: true };
    },
    {
      params: idParams,
    },
  );
