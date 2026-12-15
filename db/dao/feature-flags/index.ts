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
  desc,
  eq,
  getColumns,
  gt,
  inArray,
  lt,
  sql,
  type SQL,
} from "drizzle-orm";
import type { PgInsertValue } from "drizzle-orm/pg-core";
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
  variants: sql<FeatureFlagVariant[]>`coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'key', ${flagVariants.key},
        'name', ${flagVariants.name},
        'value', ${flagVariants.value},
        'weight', ${flagVariants.weight}
      ) order by ${flagVariants.position}
    )
    from ${flagVariants}
    where ${flagVariants.flagId} = ${featureFlags.id}
  ), '[]'::jsonb)`,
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
    const segments = [...new Set(data.segments ?? [])];
    const [row] = await db.execute<{ invalid: string | null; flag: FeatureFlagRow | null }>(sql`
      with project as (
        select id from active_projects where id = ${data.projectId}::uuid for share
      ), requested as (
        select id, ordinality from unnest(${sql.param(segments)}::uuid[]) with ordinality as r(id, ordinality)
      ), valid as (
        select s.id from segments s join requested r on r.id = s.id
        where s.project_id = ${data.projectId}::uuid for key share of s
      ), invalid as (
        select r.id from requested r where not exists (select 1 from valid v where v.id = r.id)
        order by r.ordinality limit 1
      ), saved as (
        insert into feature_flags (id, project_id, key, description, type, value, status, primary_metric, updated_at)
        select coalesce(${data.id ?? null}::uuid, uuidv7()), project.id, ${data.key},
          ${data.description === undefined ? "" : data.description}, ${data.type}, ${data.value ?? ""},
          ${data.status ?? "draft"}, ${data.primaryMetric ?? "conversion"}, coalesce(${data.updatedAt ?? null}::timestamptz, now())
        from project where not exists (select 1 from invalid) returning *
      ), inserted_segments as (
        insert into flag_segments (flag_id, segment_id, position)
        select saved.id, requested.id, (requested.ordinality - 1)::int from saved cross join requested
        returning segment_id, position
      ), inserted_variants as (
        insert into flag_variants (flag_id, key, name, value, weight, position)
        select saved.id, v.item->>'key', v.item->>'name', v.item->'value',
          (v.item->>'weight')::real, (v.ordinality - 1)::int
        from saved cross join jsonb_array_elements(${JSON.stringify(data.variants ?? [])}::text::jsonb) with ordinality as v(item, ordinality)
        returning key, name, value, weight, position
      )
      select (select id::text from invalid) as invalid,
        (select jsonb_build_object(
          'id', saved.id, 'key', saved.key, 'description', saved.description,
          'type', saved.type, 'value', saved.value, 'status', saved.status,
          'projectId', saved.project_id, 'primaryMetric', saved.primary_metric, 'measurementVersion', saved.measurement_version,
          'updatedAt', to_char(saved.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
          'segments', coalesce((select jsonb_agg(segment_id order by position) from inserted_segments), '[]'::jsonb),
          'variants', coalesce((select jsonb_agg(jsonb_build_object('key', key, 'name', name, 'value', value, 'weight', weight) order by position) from inserted_variants), '[]'::jsonb)
        ) from saved) as flag
      from project
    `);
    if (row?.invalid)
      throw new FlagInputError(
        `Segment ${row.invalid} does not belong to this project`,
      );
    return row?.flag ?? undefined;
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
        count: sql<number>`count(*)::int`,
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
                'segments', coalesce((
                  select jsonb_agg(${flagSegments.segmentId} order by ${flagSegments.position}, ${flagSegments.segmentId})
                  from ${flagSegments}
                  where ${flagSegments.flagId} = ${featureFlags.id}
                ), '[]'::jsonb),
                'variants', coalesce((
                  select jsonb_agg(jsonb_build_object(
                    'key', ${flagVariants.key},
                    'name', ${flagVariants.name},
                    'value', ${flagVariants.value},
                    'weight', ${flagVariants.weight}
                  ) order by ${flagVariants.position})
                  from ${flagVariants}
                  where ${flagVariants.flagId} = ${featureFlags.id}
                ), '[]'::jsonb)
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
                'rules', coalesce((
                  select jsonb_agg(jsonb_build_object(
                    'attribute', ${segmentRules.attribute},
                    'operator', ${segmentRules.operator},
                    'value', ${segmentRules.value}
                  ) order by ${segmentRules.position})
                  from ${segmentRules}
                  where ${segmentRules.segmentId} = ${segments.id}
                ), '[]'::jsonb)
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
    const segments = [...new Set(patch.segments ?? [])];
    const hasSegments = patch.segments !== undefined;
    const hasVariants = patch.variants !== undefined;
    for (let attempt = 1; ; attempt += 1) {
      try {
        const [row] = await db.transaction(
          (tx) =>
            tx.execute<{
              storedType: string | null;
              invalid: string | null;
              flag: FeatureFlagRow | null;
            }>(sql`
          with target as (
            select id, type from feature_flags
            where id = ${id}::uuid and project_id = ${projectId}::uuid
          ), requested as (
            select id, ordinality from unnest(${sql.param(segments)}::uuid[]) with ordinality as r(id, ordinality)
          ), valid as (
            select s.id from segments s join requested r on r.id = s.id
            where s.project_id = ${projectId}::uuid for key share of s
          ), invalid as (
            select r.id from requested r where not exists (select 1 from valid v where v.id = r.id)
            order by r.ordinality limit 1
          ), saved as (
            update feature_flags f set
              description = coalesce(${patch.description ?? null}::text, f.description),
              value = coalesce(${patch.value ?? null}::text, f.value),
              primary_metric = coalesce(${patch.primaryMetric ?? null}::text, f.primary_metric),
              measurement_version = case when
                (${patch.value !== undefined} and f.value is distinct from ${patch.value ?? null}::text)
                or (${patch.primaryMetric !== undefined} and f.primary_metric is distinct from ${patch.primaryMetric ?? null}::text)
                or (${hasSegments} and coalesce((select jsonb_agg(fs.segment_id::text order by fs.position, fs.segment_id) from flag_segments fs where fs.flag_id = f.id), '[]'::jsonb) is distinct from ${JSON.stringify(segments)}::text::jsonb)
                or (${hasVariants} and coalesce((select jsonb_agg(jsonb_build_object('key', fv.key, 'value', fv.value, 'weight', fv.weight) order by fv.position) from flag_variants fv where fv.flag_id = f.id), '[]'::jsonb) is distinct from coalesce((select jsonb_agg(jsonb_build_object('key', v.item->>'key', 'value', v.item->'value', 'weight', (v.item->>'weight')::real) order by v.ordinality) from jsonb_array_elements(${JSON.stringify(patch.variants ?? [])}::text::jsonb) with ordinality as v(item, ordinality)), '[]'::jsonb))
                then gen_random_uuid()::text else f.measurement_version end,
              updated_at = now()
            from target
            where f.id = target.id and target.type = ${patch.type}
              and not exists (select 1 from invalid)
            returning f.*
          ), dropped_segments as (
            delete from flag_segments fs using saved
            where ${hasSegments} and fs.flag_id = saved.id
              and fs.segment_id <> all(${sql.param(segments)}::uuid[])
          ), linked as (
            insert into flag_segments (flag_id, segment_id, position)
            select saved.id, r.id, (r.ordinality - 1)::int from saved cross join requested r
            on conflict (flag_id, segment_id) do update set position = excluded.position
            returning segment_id, position
          ), variant_input as (
            select v.item, v.ordinality
            from jsonb_array_elements(${JSON.stringify(patch.variants ?? [])}::text::jsonb) with ordinality as v(item, ordinality)
          ), dropped_variants as (
            delete from flag_variants fv using saved
            where ${hasVariants} and fv.flag_id = saved.id
              and fv.key <> all(select item->>'key' from variant_input)
          ), upserted_variants as (
            insert into flag_variants (flag_id, key, name, value, weight, position)
            select saved.id, v.item->>'key', v.item->>'name', v.item->'value',
              (v.item->>'weight')::real, (v.ordinality - 1)::int
            from saved cross join variant_input v
            on conflict (flag_id, key) do update set name = excluded.name,
              value = excluded.value, weight = excluded.weight, position = excluded.position
            returning key, name, value, weight, position
          )
          select (select type from target) as "storedType",
            (select id::text from invalid) as invalid,
            (select jsonb_build_object(
              'id', saved.id, 'key', saved.key, 'description', saved.description,
              'type', saved.type, 'value', saved.value, 'status', saved.status,
              'projectId', saved.project_id, 'primaryMetric', saved.primary_metric, 'measurementVersion', saved.measurement_version,
              'updatedAt', to_char(saved.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
              'segments', case when ${hasSegments}
                then coalesce((select jsonb_agg(segment_id order by position) from linked), '[]'::jsonb)
                else coalesce((select jsonb_agg(fs.segment_id order by fs.position, fs.segment_id) from flag_segments fs where fs.flag_id = saved.id), '[]'::jsonb)
              end,
              'variants', case when ${hasVariants}
                then coalesce((select jsonb_agg(jsonb_build_object('key', key, 'name', name, 'value', value, 'weight', weight) order by position) from upserted_variants), '[]'::jsonb)
                else coalesce((select jsonb_agg(jsonb_build_object('key', fv.key, 'name', fv.name, 'value', fv.value, 'weight', fv.weight) order by fv.position) from flag_variants fv where fv.flag_id = saved.id), '[]'::jsonb)
              end
            ) from saved) as flag
        `),
          { isolationLevel: "repeatable read" },
        );
        if (!row?.storedType) return undefined;
        if (row.storedType !== patch.type)
          throw new FlagInputError(`This flag's type is ${row.storedType}`);
        if (row.invalid)
          throw new FlagInputError(
            `Segment ${row.invalid} does not belong to this project`,
          );
        return row.flag ?? undefined;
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
    for (let attempt = 1; ; attempt += 1) {
      try {
        const [row] = await db.transaction(
          (tx) =>
            tx.execute<{ found: boolean; flag: FeatureFlagRow | null }>(sql`
          with saved as (
            update feature_flags f set status = ${status}, updated_at = now()
            where f.id = ${id}::uuid and f.project_id = ${projectId}::uuid
              and (f.status <> 'archived' or ${status} = 'archived')
            returning f.*
          )
          select exists (
              select 1 from feature_flags
              where id = ${id}::uuid and project_id = ${projectId}::uuid
            ) as found,
            (select jsonb_build_object(
              'id', saved.id, 'key', saved.key, 'description', saved.description,
              'type', saved.type, 'value', saved.value, 'status', saved.status,
              'projectId', saved.project_id, 'primaryMetric', saved.primary_metric, 'measurementVersion', saved.measurement_version,
              'updatedAt', to_char(saved.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
              'segments', coalesce((select jsonb_agg(fs.segment_id order by fs.position, fs.segment_id) from flag_segments fs where fs.flag_id = saved.id), '[]'::jsonb),
              'variants', coalesce((select jsonb_agg(jsonb_build_object('key', fv.key, 'name', fv.name, 'value', fv.value, 'weight', fv.weight) order by fv.position) from flag_variants fv where fv.flag_id = saved.id), '[]'::jsonb)
            ) from saved) as flag
        `),
          { isolationLevel: "repeatable read" },
        );
        return row?.found ? { flag: row.flag } : undefined;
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
  ) =>
    db.transaction(async (tx) => {
      // Lock the base row first; the aggregate select cannot use FOR UPDATE.
      const [locked] = await tx
        .select({ id: featureFlags.id })
        .from(featureFlags)
        .where(
          and(eq(featureFlags.id, id), eq(featureFlags.projectId, projectId)),
        )
        .for("update");
      if (!locked) return;
      const { variants, ...values } = build(
        requiredRow((await selectFlags(eq(featureFlags.id, id), tx))[0]),
      );
      // updatedAt is always set (it versions the ETag), so the SET is never
      // empty even when only the variants change.
      await tx
        .update(featureFlags)
        .set({ ...values, measurementVersion: sql`gen_random_uuid()::text`, updatedAt: sql`now()` })
        .where(eq(featureFlags.id, id));
      if (variants !== undefined) await setVariants(id, variants, tx);
      const [updated] = await selectFlags(eq(featureFlags.id, id), tx);
      return updated;
    }),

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
        sql`(lower(${featureFlags.key}) like ${pattern} or lower(coalesce(${featureFlags.description}, '')) like ${pattern})`,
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
        deleted: sql<boolean>`exists (select 1 from ${deleted})`,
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
                sql`exists (select 1 from ${projects} where ${projects.id} = ${projectId} and not ${projects.active})`,
              ),
            )
            .limit(MAX_LIMIT),
        ),
      )
      .returning({ id: featureFlags.id }),
};
