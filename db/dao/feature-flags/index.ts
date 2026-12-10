import type {
  FeatureFlagStatus,
  FeatureFlagVariant,
} from "shared/feature-flags";
import { db, type DbConn } from "db";
import {
  featureFlags,
  flagSegments,
  flagVariants,
} from "db/schema/feature-flags";
import { projects } from "db/schema/project";
import {
  and,
  desc,
  eq,
  getColumns,
  gt,
  inArray,
  sql,
  type SQL,
} from "drizzle-orm";
import type { PgInsertValue } from "drizzle-orm/pg-core";
import { cursorLimit, MAX_LIMIT } from "../cursor";
import { requiredRow, whereNotNull } from "db/utils";

export type FeatureFlagRow = typeof featureFlags.$inferSelect & {
  segments: string[];
  variants: FeatureFlagVariant[];
};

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

  findById: (id: string) =>
    selectFlags(eq(featureFlags.id, id))
      .limit(1)
      .then(([row]) => row),

  // The OFREP reads (by an app's key, which a cache may keep for up to 300 s)
  // require the project: a deleted project's flags stop serving at once,
  // before its delete job reaches them.
  findByKeyForScope: async (key: string, projectId: string) => {
    const [row] = await selectFlags(
      and(
        eq(featureFlags.key, key),
        eq(featureFlags.projectId, projectId),
        sql`exists (select 1 from ${projects} where ${projects.id} = ${projectId} and ${projects.active})`,
      ),
    ).limit(1);
    return row;
  },

  // A page of the project's flags (up to 200, in id order, after `after`);
  // a caller that needs them all walks the pages. None once the project is
  // deleted, as for findByKeyForScope.
  listForScope: (projectId: string, after?: string) =>
    selectFlags(
      and(
        eq(featureFlags.projectId, projectId),
        whereNotNull(gt, featureFlags.id, after),
        sql`exists (select 1 from ${projects} where ${projects.id} = ${projectId} and ${projects.active})`,
      ),
    )
      .orderBy(featureFlags.id)
      .limit(MAX_LIMIT),

  // The configuration version (the OFREP ETag): a digest of every flag's
  // id, status and updatedAt. Segment and variant edits bump updatedAt. A
  // deleted project's is the empty digest, as its flags no longer serve.
  configVersion: async (projectId: string) => {
    const [row] = await db
      .select({
        version: sql<string>`md5(coalesce(string_agg(${featureFlags.id}::text || ':' || ${featureFlags.status} || ':' || ${featureFlags.updatedAt}::text, '|' order by ${featureFlags.id}), ''))`,
      })
      .from(featureFlags)
      .where(
        and(
          eq(featureFlags.projectId, projectId),
          sql`exists (select 1 from ${projects} where ${projects.id} = ${projectId} and ${projects.active})`,
        ),
      );
    return `"${requiredRow(row).version}"`;
  },

  // Serialises a read-merge-write under a row lock. Two concurrent PATCHes
  // queue on `FOR UPDATE`, so the second merges onto the first's result
  // instead of overwriting it.
  updateMerged: async (
    id: string,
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
        .where(eq(featureFlags.id, id))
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
    if (options.search)
      filters.push(
        sql`lower(${featureFlags.key}) like ${`%${options.search.toLowerCase()}%`}`,
      );

    let after: SQL | undefined;
    if (options.cursor) {
      const [cursorRow] = await db
        .select({ updatedAt: featureFlags.updatedAt })
        .from(featureFlags)
        .where(and(eq(featureFlags.id, options.cursor), scope))
        .limit(1);
      if (!cursorRow) return [];
      after = sql`(${featureFlags.updatedAt}, ${featureFlags.id}) < (${cursorRow.updatedAt}::timestamptz, ${options.cursor}::uuid)`;
    }

    return await selectFlags(and(scope, ...filters, after))
      .orderBy(desc(featureFlags.updatedAt), desc(featureFlags.id))
      .limit(limit);
  },

  // Only drafts: the status check sits in the WHERE so a flag activated
  // concurrently is never removed.
  delete: (id: string, projectId: string) =>
    db
      .delete(featureFlags)
      .where(
        and(
          eq(featureFlags.id, id),
          eq(featureFlags.status, "draft"),
          eq(featureFlags.projectId, projectId),
        ),
      ),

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
