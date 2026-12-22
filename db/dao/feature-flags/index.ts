import type {
  FeatureFlagStatus,
  FeatureFlagType,
  FeatureFlagVariant,
} from "shared/feature-flags";
import { db, type DbConn } from "db";
import {
  featureFlags,
  flagSegments,
  flagVariants,
  segmentRules,
  segments,
} from "db/schema/feature-flags";
import { projects, activeProjects } from "db/schema/project";
import {
  and,
  count,
  desc,
  eq,
  exists,
  getColumns,
  gt,
  ilike,
  inArray,
  lt,
  ne,
  notInArray,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { QueryBuilder, type PgInsertValue } from "drizzle-orm/pg-core";
import { cursorLimit, MAX_LIMIT } from "../cursor";
import { requiredRow, whereNotNull } from "db/utils";
import { violatedConstraint } from "db/pg-errors";
import type { SegmentRow } from "./segments";

export type FeatureFlagRow = typeof featureFlags.$inferSelect & {
  segments: string[];
  variants: FeatureFlagVariant[];
};

export type ServingFlag = Pick<
  FeatureFlagRow,
  | "id"
  | "key"
  | "type"
  | "value"
  | "status"
  | "projectId"
  | "measurementVersion"
  | "segments"
  | "variants"
>;
export type ServingSegment = Pick<SegmentRow, "id" | "match" | "rules">;

export type FeatureFlagPatch = Partial<
  Omit<PgInsertValue<typeof featureFlags>, "id">
> & {
  variants?: FeatureFlagVariant[];
};

export class FlagInputError extends Error {}

const featureFlagWithSegments = {
  ...getColumns(featureFlags),
  segments: sql<
    string[]
  >`coalesce(jsonb_agg(${flagSegments.segmentId} order by ${flagSegments.position}, ${flagSegments.segmentId}) filter (where ${flagSegments.segmentId} is not null), '[]'::jsonb)`,
  variants: sql<FeatureFlagVariant[]>`coalesce(${new QueryBuilder()
    .select({
      variants: sql`jsonb_agg(jsonb_build_object('key', ${flagVariants.key}, 'name', ${flagVariants.name}, 'value', ${flagVariants.value}, 'weight', ${flagVariants.weight}) order by ${flagVariants.position})`,
    })
    .from(flagVariants)
    .where(eq(flagVariants.flagId, featureFlags.id))}, '[]'::jsonb)`,
};

function selectFlags(where: SQL | undefined, conn: DbConn = db) {
  return conn
    .select(featureFlagWithSegments)
    .from(featureFlags)
    .leftJoin(flagSegments, eq(flagSegments.flagId, featureFlags.id))
    .where(where)
    .groupBy(featureFlags.id);
}

async function setVariants(
  flagId: string,
  variants: FeatureFlagVariant[],
  conn: DbConn,
): Promise<void> {
  await conn.delete(flagVariants).where(eq(flagVariants.flagId, flagId));
  if (variants.length === 0) return;
  await conn.insert(flagVariants).values(
    variants.map((variant, position) => ({
      flagId,
      key: variant.key,
      name: variant.name,
      // `::text` first: Bun SQL binds a boolean or number as that type,
      // which Postgres refuses for jsonb.
      value: sql`${JSON.stringify(variant.value)}::text::jsonb`,
      weight: variant.weight,
      position,
    })),
  );
}

export const featureFlagDAO = {
  create: async (
    data: Omit<PgInsertValue<typeof featureFlags>, "id"> & {
      id?: string;
      segments?: string[];
      variants?: FeatureFlagVariant[];
    },
  ) => {
    const segmentIds = [...new Set(data.segments ?? [])];
    const project = db.$with("project").as(
      db
        .select({ id: projects.id })
        .from(projects)
        .where(and(eq(projects.id, data.projectId), eq(projects.active, true))),
    );
    const valid = db.$with("valid").as(
      db
        .select({ id: segments.id })
        .from(segments)
        .where(and(inArray(segments.id, segmentIds), eq(segments.projectId, data.projectId))),
    );
    const saved = db.$with("saved").as(
      db
        .insert(featureFlags)
        .select(
          db
            .select({
              id: data.id ? sql<string>`${data.id}::uuid`.as("id") : sql<string>`uuidv7()`.as("id"),
              projectId: project.id,
              key: sql<string>`${data.key}::text`.as("key"),
              description: sql<string>`${data.description === undefined ? "" : data.description}::text`.as("description"),
              type: sql<FeatureFlagType>`${data.type}::text`.as("type"),
              value: sql<string>`${data.value ?? ""}::text`.as("value"),
              status: sql<FeatureFlagStatus>`${data.status ?? "draft"}::text`.as("status"),
              primaryMetric: sql<string>`${data.primaryMetric ?? "conversion"}::text`.as("primary_metric"),
              updatedAt: (data.updatedAt ? sql<string>`${data.updatedAt}::timestamptz` : sql<string>`now()`).as("updated_at"),
            })
            .from(project)
            .where(eq(db.select({ count: count() }).from(valid), segmentIds.length)),
        )
        .returning(),
    );
    const insertedSegments = db.$with("inserted_segments").as(
      db
        .insert(flagSegments)
        .select(
          db
            .select({
              flagId: saved.id,
              segmentId: valid.id,
              position: sql<number>`array_position(${sql.param(segmentIds)}::uuid[], ${valid.id}) - 1`.as("position"),
            })
            .from(saved)
            .crossJoin(valid),
        )
        .returning({ segmentId: flagSegments.segmentId, position: flagSegments.position }),
    );
    const variantInput = db.$with("variant_input").as(
      db
        .select({
          item: sql`jsonb_array_elements(${JSON.stringify((data.variants ?? []).map((variant, position) => ({ ...variant, position })))}::text::jsonb)`.as("item"),
        })
        .from(project),
    );
    const insertedVariants = db.$with("inserted_variants").as(
      db
        .insert(flagVariants)
        .select(
          db
            .select({
              flagId: saved.id,
              key: sql<string>`${variantInput.item}->>'key'`.as("key"),
              name: sql<string>`${variantInput.item}->>'name'`.as("name"),
              value: sql`${variantInput.item}->'value'`.as("value"),
              weight: sql<number>`(${variantInput.item}->>'weight')::real`.as("weight"),
              position: sql<number>`(${variantInput.item}->>'position')::int`.as("position"),
            })
            .from(saved)
            .crossJoin(variantInput),
        )
        .returning({
          key: flagVariants.key,
          name: flagVariants.name,
          value: flagVariants.value,
          weight: flagVariants.weight,
          position: flagVariants.position,
        }),
    );
    const [row] = await db
      .with(project, valid, saved, insertedSegments, variantInput, insertedVariants)
      .select({
        validIds: sql<string[]>`coalesce(${db.select({ ids: sql`jsonb_agg(${valid.id})` }).from(valid)}, '[]'::jsonb)`,
        id: saved.id,
        key: saved.key,
        description: saved.description,
        type: saved.type,
        value: saved.value,
        status: saved.status,
        projectId: saved.projectId,
        primaryMetric: saved.primaryMetric,
        measurementVersion: saved.measurementVersion,
        updatedAt: saved.updatedAt,
        segments: sql<string[]>`coalesce(${db
          .select({ segments: sql`jsonb_agg(${insertedSegments.segmentId} order by ${insertedSegments.position})` })
          .from(insertedSegments)}, '[]'::jsonb)`,
        variants: sql<FeatureFlagVariant[]>`coalesce(${db
          .select({
            variants: sql`jsonb_agg(jsonb_build_object('key', ${insertedVariants.key}, 'name', ${insertedVariants.name}, 'value', ${insertedVariants.value}, 'weight', ${insertedVariants.weight}) order by ${insertedVariants.position})`,
          })
          .from(insertedVariants)}, '[]'::jsonb)`,
      })
      .from(project)
      .leftJoin(saved, sql`true`);
    const invalid = segmentIds.find((id) => !row?.validIds.includes(id));
    if (invalid)
      throw new FlagInputError(
        `Segment ${invalid} does not belong to this project`,
      );
    if (!row?.id) return undefined;
    const { validIds, ...flag } = row;
    return flag as FeatureFlagRow;
  },

  findById: (id: string, projectId: string) =>
    selectFlags(
      and(eq(featureFlags.id, id), eq(featureFlags.projectId, projectId)),
    )
      .limit(1)
      .then(([row]) => row),

  findByIds: (ids: string[], projectId: string) =>
    selectFlags(
      and(inArray(featureFlags.id, ids), eq(featureFlags.projectId, projectId)),
    ).limit(MAX_LIMIT),

  countByStatus: (projectId: string) =>
    db
      .select({
        status: featureFlags.status,
        count: count(),
      })
      .from(featureFlags)
      .where(eq(featureFlags.projectId, projectId))
      .groupBy(featureFlags.status),

  servingConfig: (projectId: string) =>
    db.transaction(
      async (tx) => {
        const [project] = await tx
          .select({ id: activeProjects.id })
          .from(activeProjects)
          .where(eq(activeProjects.id, projectId));
        if (!project) return undefined;

        const flags: ServingFlag[] = [];
        const stamps: string[] = [];
        for (let after: string | undefined; ; ) {
          const page = await tx
            .select({
              flag: sql<ServingFlag>`jsonb_build_object(
                'id', ${featureFlags.id},
                'key', ${featureFlags.key},
                'type', ${featureFlags.type},
                'value', ${featureFlags.value},
                'status', ${featureFlags.status},
                'projectId', ${featureFlags.projectId},
                'measurementVersion', ${featureFlags.measurementVersion},
                'segments', coalesce(${db
                  .select({ segments: sql`jsonb_agg(${flagSegments.segmentId} order by ${flagSegments.position}, ${flagSegments.segmentId})` })
                  .from(flagSegments)
                  .where(eq(flagSegments.flagId, featureFlags.id))}, '[]'::jsonb),
                'variants', coalesce(${db
                  .select({
                    variants: sql`jsonb_agg(jsonb_build_object('key', ${flagVariants.key}, 'name', ${flagVariants.name}, 'value', ${flagVariants.value}, 'weight', ${flagVariants.weight}) order by ${flagVariants.position})`,
                  })
                  .from(flagVariants)
                  .where(eq(flagVariants.flagId, featureFlags.id))}, '[]'::jsonb)
              )`,
              stamp: sql<string>`${featureFlags.id}::text || ':' || ${featureFlags.status} || ':' || ${featureFlags.updatedAt}::text`,
            })
            .from(featureFlags)
            .where(
              and(
                eq(featureFlags.projectId, projectId),
                after ? gt(featureFlags.id, after) : undefined,
              ),
            )
            .orderBy(featureFlags.id)
            .limit(MAX_LIMIT);
          for (const { flag, stamp } of page) {
            flags.push(flag);
            stamps.push(stamp);
          }
          after = page.at(-1)?.flag.id;
          if (page.length < MAX_LIMIT) break;
        }

        const servingSegments: ServingSegment[] = [];
        for (let after: string | undefined; ; ) {
          const page = await tx
            .select({
              segment: sql<ServingSegment>`jsonb_build_object(
                'id', ${segments.id},
                'match', ${segments.match},
                'rules', coalesce(${db
                  .select({
                    rules: sql`jsonb_agg(jsonb_build_object('attribute', ${segmentRules.attribute}, 'operator', ${segmentRules.operator}, 'value', ${segmentRules.value}) order by ${segmentRules.position})`,
                  })
                  .from(segmentRules)
                  .where(eq(segmentRules.segmentId, segments.id))}, '[]'::jsonb)
              )`,
            })
            .from(segments)
            .where(
              and(
                eq(segments.projectId, projectId),
                after ? gt(segments.id, after) : undefined,
              ),
            )
            .orderBy(segments.id)
            .limit(MAX_LIMIT);
          servingSegments.push(...page.map(({ segment }) => segment));
          after = page.at(-1)?.segment.id;
          if (page.length < MAX_LIMIT) break;
        }

        return {
          flags,
          segments: servingSegments,
          etag: `"${new Bun.CryptoHasher("md5").update(stamps.join("|")).digest("hex")}"`,
        };
      },
      { isolationLevel: "repeatable read" },
    ),

  update: async (
    id: string,
    projectId: string,
    patch: {
      type: string;
      description?: string;
      value?: string;
      primaryMetric?: string;
      segments?: string[];
      variants?: FeatureFlagVariant[];
    },
  ) => {
    const segmentIds = [...new Set(patch.segments ?? [])];
    const hasSegments = patch.segments !== undefined;
    const hasVariants = patch.variants !== undefined;
    const variants = (patch.variants ?? []).map((variant, position) => ({ ...variant, position }));
    const target = db.$with("target").as(
      db
        .select({ id: featureFlags.id, type: featureFlags.type })
        .from(featureFlags)
        .where(and(eq(featureFlags.id, id), eq(featureFlags.projectId, projectId))),
    );
    const valid = db.$with("valid").as(
      db
        .select({ id: segments.id })
        .from(segments)
        .where(and(inArray(segments.id, segmentIds), eq(segments.projectId, projectId))),
    );
    const variantInput = db.$with("variant_input").as(
      db
        .select({
          item: sql`jsonb_array_elements(${JSON.stringify(variants)}::text::jsonb)`.as("item"),
        })
        .from(featureFlags)
        .where(eq(featureFlags.id, id)),
    );
    const changed = [
      patch.value === undefined ? undefined : ne(featureFlags.value, patch.value),
      patch.primaryMetric === undefined ? undefined : ne(featureFlags.primaryMetric, patch.primaryMetric),
      hasSegments
        ? sql`coalesce(${db
            .select({
              segments: sql`jsonb_agg(${flagSegments.segmentId}::text order by ${flagSegments.position}, ${flagSegments.segmentId})`,
            })
            .from(flagSegments)
            .where(eq(flagSegments.flagId, featureFlags.id))}, '[]'::jsonb) is distinct from ${JSON.stringify(segmentIds)}::text::jsonb`
        : undefined,
      hasVariants
        ? sql`coalesce(${db
            .select({
              variants: sql`jsonb_agg(jsonb_build_object('key', ${flagVariants.key}, 'value', ${flagVariants.value}, 'weight', ${flagVariants.weight}) order by ${flagVariants.position})`,
            })
            .from(flagVariants)
            .where(eq(flagVariants.flagId, featureFlags.id))}, '[]'::jsonb) is distinct from coalesce(${db
            .select({
              variants: sql`jsonb_agg(jsonb_build_object('key', ${variantInput.item}->>'key', 'value', ${variantInput.item}->'value', 'weight', (${variantInput.item}->>'weight')::real) order by (${variantInput.item}->>'position')::int)`,
            })
            .from(variantInput)}, '[]'::jsonb)`
        : undefined,
    ].filter((condition) => condition !== undefined);
    const saved = db.$with("saved").as(
      db
        .update(featureFlags)
        .set({
          description: patch.description ?? featureFlags.description,
          value: patch.value ?? featureFlags.value,
          primaryMetric: patch.primaryMetric ?? featureFlags.primaryMetric,
          measurementVersion:
            changed.length === 0
              ? featureFlags.measurementVersion
              : sql`case when ${or(...changed)} then gen_random_uuid()::text else ${featureFlags.measurementVersion} end`,
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(featureFlags.id, id),
            eq(featureFlags.projectId, projectId),
            eq(featureFlags.type, patch.type as FeatureFlagType),
            hasSegments
              ? eq(db.select({ count: count() }).from(valid), segmentIds.length)
              : undefined,
          ),
        )
        .returning(),
    );
    const droppedSegments = db.$with("dropped_segments").as(
      db
        .delete(flagSegments)
        .where(
          and(
            inArray(flagSegments.flagId, db.select({ id: saved.id }).from(saved)),
            notInArray(flagSegments.segmentId, segmentIds),
          ),
        )
        .returning({ segmentId: flagSegments.segmentId }),
    );
    const linked = db.$with("linked").as(
      db
        .insert(flagSegments)
        .select(
          db
            .select({
              flagId: saved.id,
              segmentId: valid.id,
              position: sql<number>`array_position(${sql.param(segmentIds)}::uuid[], ${valid.id}) - 1`.as("position"),
            })
            .from(saved)
            .crossJoin(valid),
        )
        .onConflictDoUpdate({
          target: [flagSegments.flagId, flagSegments.segmentId],
          set: { position: sql`excluded.position` },
        })
        .returning({ segmentId: flagSegments.segmentId, position: flagSegments.position }),
    );
    const droppedVariants = db.$with("dropped_variants").as(
      db
        .delete(flagVariants)
        .where(
          and(
            inArray(flagVariants.flagId, db.select({ id: saved.id }).from(saved)),
            notInArray(flagVariants.key, variants.map((variant) => variant.key)),
          ),
        )
        .returning({ key: flagVariants.key }),
    );
    const upsertedVariants = db.$with("upserted_variants").as(
      db
        .insert(flagVariants)
        .select(
          db
            .select({
              flagId: saved.id,
              key: sql<string>`${variantInput.item}->>'key'`.as("key"),
              name: sql<string>`${variantInput.item}->>'name'`.as("name"),
              value: sql`${variantInput.item}->'value'`.as("value"),
              weight: sql<number>`(${variantInput.item}->>'weight')::real`.as("weight"),
              position: sql<number>`(${variantInput.item}->>'position')::int`.as("position"),
            })
            .from(saved)
            .crossJoin(variantInput),
        )
        .onConflictDoUpdate({
          target: [flagVariants.flagId, flagVariants.key],
          set: {
            name: sql`excluded.name`,
            value: sql`excluded.value`,
            weight: sql`excluded.weight`,
            position: sql`excluded.position`,
          },
        })
        .returning({
          key: flagVariants.key,
          name: flagVariants.name,
          value: flagVariants.value,
          weight: flagVariants.weight,
          position: flagVariants.position,
        }),
    );
    const inputs = [...(hasSegments ? [valid] : []), ...(hasVariants ? [variantInput] : [])];
    const writes = [
      ...(hasSegments ? [droppedSegments, linked] : []),
      ...(hasVariants ? [droppedVariants, upsertedVariants] : []),
    ];
    for (let attempt = 1; ; attempt += 1) {
      try {
        const [row] = await db.transaction(
          (tx) =>
            tx
              .with(target, ...inputs, saved, ...writes)
              .select({
                storedType: target.type,
                validIds: hasSegments
                  ? sql<string[]>`coalesce(${db.select({ ids: sql`jsonb_agg(${valid.id})` }).from(valid)}, '[]'::jsonb)`
                  : sql<string[]>`'[]'::jsonb`,
                id: saved.id,
                key: saved.key,
                description: saved.description,
                type: saved.type,
                value: saved.value,
                status: saved.status,
                projectId: saved.projectId,
                primaryMetric: saved.primaryMetric,
                measurementVersion: saved.measurementVersion,
                updatedAt: saved.updatedAt,
                segments: sql<string[]>`coalesce(${
                  hasSegments
                    ? db
                        .select({ segments: sql`jsonb_agg(${linked.segmentId} order by ${linked.position})` })
                        .from(linked)
                    : db
                        .select({
                          segments: sql`jsonb_agg(${flagSegments.segmentId} order by ${flagSegments.position}, ${flagSegments.segmentId})`,
                        })
                        .from(flagSegments)
                        .where(eq(flagSegments.flagId, saved.id))
                }, '[]'::jsonb)`,
                variants: sql<FeatureFlagVariant[]>`coalesce(${
                  hasVariants
                    ? db
                        .select({
                          variants: sql`jsonb_agg(jsonb_build_object('key', ${upsertedVariants.key}, 'name', ${upsertedVariants.name}, 'value', ${upsertedVariants.value}, 'weight', ${upsertedVariants.weight}) order by ${upsertedVariants.position})`,
                        })
                        .from(upsertedVariants)
                    : db
                        .select({
                          variants: sql`jsonb_agg(jsonb_build_object('key', ${flagVariants.key}, 'name', ${flagVariants.name}, 'value', ${flagVariants.value}, 'weight', ${flagVariants.weight}) order by ${flagVariants.position})`,
                        })
                        .from(flagVariants)
                        .where(eq(flagVariants.flagId, saved.id))
                }, '[]'::jsonb)`,
              })
              .from(target)
              .leftJoin(saved, eq(saved.id, target.id)),
          { isolationLevel: "repeatable read" },
        );
        if (!row?.storedType) return undefined;
        if (row.storedType !== patch.type)
          throw new FlagInputError(`This flag's type is ${row.storedType}`);
        const invalid = segmentIds.find((segmentId) => !row.validIds.includes(segmentId));
        if (hasSegments && invalid)
          throw new FlagInputError(
            `Segment ${invalid} does not belong to this project`,
          );
        if (!row.id) return undefined;
        const { storedType, validIds, ...flag } = row;
        return flag as FeatureFlagRow;
      } catch (error) {
        if (attempt < 3 && violatedConstraint(error, "40001")) continue;
        throw error;
      }
    }
  },

  setStatus: async (
    id: string,
    projectId: string,
    status: FeatureFlagStatus,
  ) => {
    const saved = db.$with("saved").as(
      db
        .update(featureFlags)
        .set({ status, updatedAt: sql`now()` })
        .where(
          and(
            eq(featureFlags.id, id),
            eq(featureFlags.projectId, projectId),
            status === "archived" ? undefined : ne(featureFlags.status, "archived"),
          ),
        )
        .returning(),
    );
    for (let attempt = 1; ; attempt += 1) {
      try {
        const [row] = await db.transaction(
          (tx) =>
            tx
              .with(saved)
              .select({
                found: featureFlags.id,
                id: saved.id,
                key: saved.key,
                description: saved.description,
                type: saved.type,
                value: saved.value,
                status: saved.status,
                projectId: saved.projectId,
                primaryMetric: saved.primaryMetric,
                measurementVersion: saved.measurementVersion,
                updatedAt: saved.updatedAt,
                segments: sql<string[]>`coalesce(${db
                  .select({
                    segments: sql`jsonb_agg(${flagSegments.segmentId} order by ${flagSegments.position}, ${flagSegments.segmentId})`,
                  })
                  .from(flagSegments)
                  .where(eq(flagSegments.flagId, saved.id))}, '[]'::jsonb)`,
                variants: sql<FeatureFlagVariant[]>`coalesce(${db
                  .select({
                    variants: sql`jsonb_agg(jsonb_build_object('key', ${flagVariants.key}, 'name', ${flagVariants.name}, 'value', ${flagVariants.value}, 'weight', ${flagVariants.weight}) order by ${flagVariants.position})`,
                  })
                  .from(flagVariants)
                  .where(eq(flagVariants.flagId, saved.id))}, '[]'::jsonb)`,
              })
              .from(featureFlags)
              .leftJoin(saved, eq(saved.id, featureFlags.id))
              .where(and(eq(featureFlags.id, id), eq(featureFlags.projectId, projectId))),
          { isolationLevel: "repeatable read" },
        );
        if (!row) return undefined;
        const { found, ...flag } = row;
        return { flag: row.id ? (flag as FeatureFlagRow) : null };
      } catch (error) {
        if (attempt < 3 && violatedConstraint(error, "40001")) continue;
        throw error;
      }
    }
  },

  updateMerged: async (
    id: string,
    projectId: string,
    build: (current: FeatureFlagRow) => FeatureFlagPatch,
  ) => {
    for (let attempt = 1; ; attempt += 1) {
      const outcome = await db.transaction(async (tx) => {
        const owned = and(eq(featureFlags.id, id), eq(featureFlags.projectId, projectId));
        const [stamp] = await tx.select({ version: sql<string>`xmin::text` }).from(featureFlags).where(owned);
        const [current] = await selectFlags(owned, tx);
        if (!stamp || !current) return "gone";
        const { variants, ...values } = build(current);
        // updatedAt is always set (it versions the ETag), so the SET is never
        // empty even when only the variants change.
        const [saved] = await tx
          .update(featureFlags)
          .set({ ...values, measurementVersion: sql`gen_random_uuid()::text`, updatedAt: sql`now()` })
          .where(and(eq(featureFlags.id, id), sql`xmin::text = ${stamp.version}`))
          .returning({ id: featureFlags.id });
        if (!saved) return "changed";
        if (variants !== undefined) await setVariants(id, variants, tx);
        return (await selectFlags(eq(featureFlags.id, id), tx))[0];
      });
      if (outcome !== "changed") return outcome === "gone" ? undefined : outcome;
      if (attempt >= 10) throw new Error("The flag keeps changing");
    }
  },

  list: async (options: {
    cursor?: string;
    limit?: number;
    status?: FeatureFlagStatus;
    type?: FeatureFlagType;
    search?: string;
    projectId: string;
  }) => {
    const limit = cursorLimit(options.limit);
    const scope = eq(featureFlags.projectId, options.projectId);

    const filters = [];
    if (options.status) filters.push(eq(featureFlags.status, options.status));
    if (options.type) filters.push(eq(featureFlags.type, options.type));
    if (options.search) {
      // LIKE's own wildcards in the search are matched literally.
      const pattern = `%${options.search.toLowerCase().replace(/[\\%_]/g, "\\$&")}%`;
      filters.push(
        or(
          ilike(featureFlags.key, pattern),
          ilike(sql`coalesce(${featureFlags.description}, '')`, pattern),
        ),
      );
    }

    return await selectFlags(
      and(scope, ...filters, whereNotNull(lt, featureFlags.id, options.cursor)),
    )
      .orderBy(desc(featureFlags.id))
      .limit(limit);
  },

  delete: async (id: string, projectId: string) => {
    const deleted = db.$with("deleted").as(
      db
        .delete(featureFlags)
        .where(
          and(
            eq(featureFlags.id, id),
            eq(featureFlags.status, "draft"),
            eq(featureFlags.projectId, projectId),
          ),
        )
        .returning({ id: featureFlags.id }),
    );
    const [row] = await db
      .with(deleted)
      .select({
        status: featureFlags.status,
        deleted: sql<boolean>`${exists(db.select({ id: deleted.id }).from(deleted))}`,
      })
      .from(featureFlags)
      .where(
        and(eq(featureFlags.id, id), eq(featureFlags.projectId, projectId)),
      );
    return row;
  },

  deleteByProject: (projectId: string) =>
    db
      .delete(featureFlags)
      .where(
        inArray(
          featureFlags.id,
          db
            .select({ id: featureFlags.id })
            .from(featureFlags)
            .where(
              and(
                eq(featureFlags.projectId, projectId),
                exists(
                  db
                    .select({ id: projects.id })
                    .from(projects)
                    .where(and(eq(projects.id, projectId), eq(projects.active, false))),
                ),
              ),
            )
            .limit(MAX_LIMIT),
        ),
      )
      .returning({ id: featureFlags.id }),
};
