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
import { and, desc, eq, getColumns, inArray, sql, type SQL } from "drizzle-orm";
import { alias, type PgInsertValue } from "drizzle-orm/pg-core";
import { cursorLimit } from "../cursor";
import { one } from "db/utils";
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

function selectFlags(
  where: SQL | undefined,
  conn: DbConn = db,
  includeCursor = false,
) {
  return conn
    .select({
      ...featureFlagWithSegments,
      ...(includeCursor
        ? {
            cursor: sql<string>`to_char(${featureFlags.updatedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' || ${featureFlags.id}::text`,
          }
        : {}),
    })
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
      value: variant.value,
      weight: variant.weight,
      position,
    })),
  );
}

export const featureFlagDAO = {
  countByProject: (projectId: string) =>
    db.$count(featureFlags, eq(featureFlags.projectId, projectId)),

  create: async (
    data: Omit<PgInsertValue<typeof featureFlags>, "id"> & {
      id?: string;
      segments?: string[];
      variants?: FeatureFlagVariant[];
    },
  ) => {
    const { segments = [], variants = [], ...values } = data;
    return db.transaction(async (tx) => {
      const created = one(
        await tx
          .insert(featureFlags)
          .values(values)
          .returning({ id: featureFlags.id }),
      );
      await setSegments(created.id, segments, tx);
      await setVariants(created.id, variants, tx);
      return one(await selectFlags(eq(featureFlags.id, created.id), tx));
    });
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
  // edits bump updatedAt. No row means the project is gone.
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
      .where(eq(projects.id, projectId));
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
        one(await selectFlags(eq(featureFlags.id, id), tx)),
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

    // The cursor row is read in the same statement; a cursor outside the
    // project matches no row, so the comparison is NULL and the page empty.
    const cursorRow = alias(featureFlags, "cursor_row");
    const [cursorTime, cursorId] = options.cursor?.split("|") ?? [];
    const after =
      cursorId && cursorTime && !Number.isNaN(Date.parse(cursorTime))
        ? sql`(${featureFlags.updatedAt}, ${featureFlags.id}) < (${cursorTime}::timestamptz, ${cursorId}::uuid)`
        : options.cursor
          ? sql`(${featureFlags.updatedAt}, ${featureFlags.id}) < (${db
              .select({ updatedAt: cursorRow.updatedAt, id: cursorRow.id })
              .from(cursorRow)
              .where(
                and(
                  eq(cursorRow.id, options.cursor),
                  eq(cursorRow.projectId, options.projectId),
                ),
              )})`
          : undefined;

    return await selectFlags(and(scope, ...filters, after), db, true)
      .orderBy(desc(featureFlags.updatedAt), desc(featureFlags.id))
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
};
