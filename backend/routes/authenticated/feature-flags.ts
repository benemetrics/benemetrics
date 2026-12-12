import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { segmentDAO } from "db/dao/feature-flags/segments";
import {
  flagStatusSchema,
  flagTypeSchema,
  flagVariantSchema,
  targetingRuleSchema,
} from "shared/feature-flags";
import { featureFlagDAO, FlagInputError } from "db/dao/feature-flags";
import { forget, keys } from "../../cache";
import type { ProjectScoped } from "./projects";
import {
  assertTargetingRules,
  assertValue,
  assertVariants,
  resolveSegments,
} from "../../domain/flag-validation";
import { computeResults, computeWinners } from "../../domain/flag-stats";
import { assertFound, idCursorQuery } from "../../domain/route-schemas";
import {
  evaluateFlag,
  flagConfig,
  matchedSegmentIds,
  publishFlagChange,
} from "../../domain/flag-evaluation";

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
      const segment = await assertFound(segmentDAO.create({ ...body, projectId: project.id }));
      await forget(keys.flags(project.id));
      return segment;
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
    { query: idCursorQuery },
  )
  .get(
    "/:id/flags",
    ({ params: { id }, query, project }) =>
      segmentDAO.listFlags({
        segmentId: id,
        projectId: project.id,
        cursor: query.cursor,
        limit: query.limit,
      }),
    { params: idParams, query: idCursorQuery },
  )
  .patch(
    "/:id",
    async ({ params: { id }, project, body }) => {
      if (body.rules !== undefined) assertTargetingRules(body.rules);
      const updated = await assertFound(
        segmentDAO.update(id, project.id, body),
      );
      if (body.rules !== undefined || body.match !== undefined)
        await publishFlagChange(project.id);
      return updated;
    },
    {
      params: idParams,
      body: arktype({
        name: "string >= 1?",
        description: "string?",
        match: "'all' | 'any'?",
        rules: targetingRuleSchema.array().optional(),
      }),
    },
  )
  .delete(
    "/:id",
    async ({ params: { id }, project }) => {
      // A segment of another project, or a missing one, is a no-op 200.
      if (await segmentDAO.delete(id, project.id))
        await publishFlagChange(project.id);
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

// The DAO's refusals of a flag's own data are the client's error (400).
function badInput(error: unknown): never {
  if (error instanceof FlagInputError)
    throw status(400, { error: error.message });
  throw error;
}

export const featureFlagRoutes = new Elysia<"/feature-flags", ProjectScoped>({
  prefix: "/feature-flags",
})
  .post(
    "/",
    async ({ body, project }) => {
      const variants = body.variants ?? [];
      assertVariants(variants, body.type);
      assertValue(body.type, body.value);
      // A project deleted after the access check: 404, telling no one.
      const created = await assertFound(
        featureFlagDAO
          .create({
            ...body,
            projectId: project.id,
            value: String(body.value),
            variants,
          })
          .catch(badInput),
      );
      await publishFlagChange(project.id);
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
        cursor: "string.uuid?",
        limit: "string.integer.parse?",
        "status?": flagStatusSchema,
        "type?": flagTypeSchema,
        search: "string?",
      }),
    },
  )
  .get("/counts", ({ project }) => featureFlagDAO.countByStatus(project.id))
  .get(
    "/winners",
    async ({ query, project }) =>
      computeWinners(await featureFlagDAO.findByIds(query.ids, project.id)),
    {
      // "|"-separated: the framework splits commas into arrays first.
      query: arktype({
        ids: arktype("string")
          .pipe((ids) => ids.split("|"))
          .to("string.uuid[] <= 50"),
      }),
    },
  )
  .group("/:id", { params: idParams }, (group) =>
    group
      .get("/segments", ({ params: { id }, project }) =>
        segmentDAO.listForFlag(id, project.id),
      )
      // One statement each, scoped to the project, so they need no lookup
      // first. The client sends the flag's type (fixed at creation), so the
      // value and variants are checked here; the statement applies the patch
      // only if the stored type matches (400 otherwise).
      .patch(
        "/",
        async ({ params: { id }, project, body }) => {
          if (body.variants !== undefined)
            assertVariants(body.variants, body.type);
          if (body.value !== undefined) assertValue(body.type, body.value);
          const { value, ...rest } = body;
          const updated = await assertFound(
            featureFlagDAO
              .update(id, project.id, {
                ...rest,
                ...(value !== undefined ? { value: String(value) } : {}),
              })
              .catch(badInput),
          );
          await publishFlagChange(project.id);
          return updated;
        },
        {
          body: arktype({
            type: flagTypeSchema,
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
        async ({ params: { id }, project, body }) => {
          const { flag } = await assertFound(
            featureFlagDAO.setStatus(id, project.id, body.status),
          );
          if (!flag)
            throw status(400, { error: "Archived flags cannot change status" });
          await publishFlagChange(project.id);
          return flag;
        },
        {
          body: arktype({ status: flagStatusSchema }),
        },
      )
      // Results, dry-run and promote need the flag before anything else.
      .resolve(async ({ params: { id }, project }) => ({
        flag: await assertFound(featureFlagDAO.findById(id, project.id)),
      }))
      .get("/results", ({ flag }) => computeResults(flag))
      // A preview shows what the flag would serve once active, so status is
      // ignored. It never logs an exposure.
      .post(
        "/dry-run",
        async ({ flag, body }) => {
          if (body.variants !== undefined)
            assertVariants(body.variants, flag.type);
          const targetingKey = body.targetingKey ?? "";
          const segments =
            body.segments !== undefined
              ? await resolveSegments(flag.projectId, body.segments)
              : flag.segments;
          const result = evaluateFlag(
            {
              ...flag,
              variants: body.variants ?? flag.variants,
              segments,
            },
            targetingKey,
            matchedSegmentIds(
              (await flagConfig(flag.projectId)).segments.filter((segment) =>
                segments.includes(segment.id),
              ),
              targetingKey,
              body.context,
            ),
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
        const results = await computeResults(flag);
        const winnerKey = rawKey ?? results.recommendation.winner;
        const noWinner = status(400, {
          error: "No significant winner to promote yet",
        });
        if (!results.variants.find((v) => v.key === winnerKey)?.isSignificant)
          throw noWinner;
        const updated = await assertFound(
          featureFlagDAO.updateMerged(flag.id, flag.projectId, (current) => {
            if (
              current.measurementVersion !== flag.measurementVersion ||
              current.updatedAt !== flag.updatedAt ||
              current.status !== flag.status ||
              current.value !== flag.value ||
              current.primaryMetric !== flag.primaryMetric ||
              JSON.stringify(current.variants) !== JSON.stringify(flag.variants) ||
              JSON.stringify(current.segments) !== JSON.stringify(flag.segments)
            )
              throw status(409, { error: "Flag changed; reload results before promoting" });
            const winner = current.variants.find((v) => v.key === winnerKey);
            if (!winner) throw noWinner;
            return {
              variants: current.variants.map((variant) => ({
                ...variant,
                weight: 0,
              })),
              value:
                typeof winner.value === "string" && current.type !== "json"
                  ? winner.value
                  : (JSON.stringify(winner.value) ?? ""),
            };
          }),
        );
        await publishFlagChange(flag.projectId);
        return updated;
      }),
  )
  .delete(
    "/:id",
    async ({ params: { id }, project }) => {
      // A flag of another project, or a missing one, is a no-op 200.
      const result = await featureFlagDAO.delete(id, project.id);
      if (!result) return;
      // Removing a served flag would make SDKs get FLAG_NOT_FOUND; live
      // flags are retired by archiving.
      if (!result.deleted)
        throw status(400, { error: "Only draft flags can be deleted" });
      await publishFlagChange(project.id);
    },
    {
      params: idParams,
    },
  );
