import type {
  FeatureFlagStatus,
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
import { projects } from "db/schema/project";
import {
  and,
  desc,
  eq,
  getColumns,
  inArray,
  lt,
  sql,
  type SQL,
} from "drizzle-orm";
import type { PgInsertValue } from "drizzle-orm/pg-core";
import { cursorLimit, MAX_LIMIT } from "../cursor";
import { requiredRow, whereNotNull } from "db/utils";
import type { SegmentRow } from "./segments";

export type FeatureFlagRow = typeof featureFlags.$inferSelect & {
  segments: string[];
  variants: FeatureFlagVariant[];
};

// The fields evaluation reads; OFREP serves them from the cache.
export type ServingFlag = Pick<
  FeatureFlagRow,
  | "id"
  | "key"
  | "type"
  | "value"
  | "status"
  | "projectId"
  | "segments"
  | "variants"
>;
export type ServingSegment = Pick<SegmentRow, "id" | "match" | "rules">;

export type FeatureFlagPatch = Partial<
  Omit<PgInsertValue<typeof featureFlags>, "id">
> & {
  segments?: string[];
  variants?: FeatureFlagVariant[];
};

export class InvalidSegmentError extends Error {
  constructor(readonly segmentId: string) {
    super(`Segment ${segmentId} does not belong to this project`);
  }
}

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

async function setSegments(
  flagId: string,
  segmentIds: string[],
  conn: DbConn,
): Promise<void> {
  await conn.delete(flagSegments).where(eq(flagSegments.flagId, flagId));
  const unique = [...new Set(segmentIds)];
  if (unique.length === 0) return;
  await conn
    .insert(flagSegments)
    .values(
      unique.map((segmentId, position) => ({ flagId, segmentId, position })),
    )
    .onConflictDoNothing();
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
  // One statement: the active project under a share lock (a project delete
  // waits for it), the requested segments checked against the project, then
  // the flag, its segment links and variants. Undefined when the project is
  // gone or inactive (the route's 404); InvalidSegmentError (400) names the
  // first segment outside the project, and nothing is stored. The column
  // defaults are restated because `insert … select` cannot use DEFAULT.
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
        select id from projects where id = ${data.projectId}::uuid and active for share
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
          'projectId', saved.project_id, 'primaryMetric', saved.primary_metric,
          'updatedAt', to_char(saved.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
          'segments', coalesce((select jsonb_agg(segment_id order by position) from inserted_segments), '[]'::jsonb),
          'variants', coalesce((select jsonb_agg(jsonb_build_object('key', key, 'name', name, 'value', value, 'weight', weight) order by position) from inserted_variants), '[]'::jsonb)
        ) from saved) as flag
      from project
    `);
    if (row?.invalid) throw new InvalidSegmentError(row.invalid);
    return row?.flag ?? undefined;
  },

  // Scoped to the project in the WHERE: a flag of another project is not
  // found, the same as a missing one.
  findById: (id: string, projectId: string) =>
    selectFlags(
      and(eq(featureFlags.id, id), eq(featureFlags.projectId, projectId)),
    )
      .limit(1)
      .then(([row]) => row),

  findByIds: (ids: string[], projectId: string) =>
    selectFlags(
      and(inArray(featureFlags.id, ids), eq(featureFlags.projectId, projectId)),
    ),

  // The flags page header: how many flags the project has in each status.
  countByStatus: (projectId: string) =>
    db
      .select({
        status: featureFlags.status,
        count: sql<number>`count(*)::int`,
      })
      .from(featureFlags)
      .where(eq(featureFlags.projectId, projectId))
      .groupBy(featureFlags.status),

  // Everything OFREP serves for a project, read in one statement so the
  // flags, segments and ETag come from the same snapshot. The ETag is a
  // digest of every flag's id, status and updatedAt; segment and variant
  // edits bump updatedAt. No row means the project is gone or inactive
  // (being deleted), so its flags stop serving.
  servingConfig: async (projectId: string) => {
    const [row] = await db
      .select({
        flags: sql<ServingFlag[]>`coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', ${featureFlags.id},
            'key', ${featureFlags.key},
            'type', ${featureFlags.type},
            'value', ${featureFlags.value},
            'status', ${featureFlags.status},
            'projectId', ${featureFlags.projectId},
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
          ) order by ${featureFlags.id})
          from ${featureFlags}
          where ${featureFlags.projectId} = ${projectId}
        ), '[]'::jsonb)`,
        segments: sql<ServingSegment[]>`coalesce((
          select jsonb_agg(jsonb_build_object(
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
          ))
          from ${segments}
          where ${segments.projectId} = ${projectId}
        ), '[]'::jsonb)`,
        etag: sql<string>`(
          select '"' || md5(coalesce(string_agg(${featureFlags.id}::text || ':' || ${featureFlags.status} || ':' || ${featureFlags.updatedAt}::text, '|' order by ${featureFlags.id}), '')) || '"'
          from ${featureFlags}
          where ${featureFlags.projectId} = ${projectId}
        )`,
      })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.active, true)));
    return row;
  },

  // Serialises a read-merge-write under a row lock. Two concurrent PATCHes
  // queue on `FOR UPDATE`, so the second merges onto the first's result
  // instead of overwriting it. The lock is scoped to the project: a flag of
  // another project is not found (undefined), the same as a missing one.
  updateMerged: async (
    id: string,
    projectId: string,
    build: (
      current: FeatureFlagRow,
      tx: DbConn,
    ) => FeatureFlagPatch | Promise<FeatureFlagPatch>,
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
      const { segments, variants, ...values } = await build(
        requiredRow((await selectFlags(eq(featureFlags.id, id), tx))[0]),
        tx,
      );
      // updatedAt is always set (it versions the ETag), so the SET is never
      // empty even when only segments or variants change.
      await tx
        .update(featureFlags)
        .set({ ...values, updatedAt: sql`now()` })
        .where(eq(featureFlags.id, id));
      if (segments !== undefined) await setSegments(id, segments, tx);
      if (variants !== undefined) await setVariants(id, variants, tx);
      const [updated] = await selectFlags(eq(featureFlags.id, id), tx);
      return updated;
    }),

  list: async (options: {
    cursor?: string;
    limit?: number;
    status?: FeatureFlagStatus;
    type?: string;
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

    // Newest first by id (a uuidv7, so creation order): edits never move a
    // flag, and the cursor is the last row's id.
    return await selectFlags(
      and(scope, ...filters, whereNotNull(lt, featureFlags.id, options.cursor)),
    )
      .orderBy(desc(featureFlags.id))
      .limit(limit);
  },

  // Only drafts: the status check sits in the DELETE's WHERE so a flag
  // activated concurrently is never removed. One statement returns the flag
  // as it stood and whether it went; no row means it was never in the project.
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

  // The project delete job's step: up to 200 of a deleted project's flags,
  // with their variants and segment links (cascade). Returns their ids,
  // none once all are gone; a live project's flags are never taken.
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
