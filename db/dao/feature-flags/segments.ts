import type { TargetingRule } from "shared/feature-flags";
import { db, type DbConn } from "db";
import {
  featureFlags,
  flagSegments,
  segmentRules,
  segments,
} from "db/schema/feature-flags";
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
import { cursorLimit } from "../cursor";
import { one, whereNotNull } from "db/utils";

type SegmentInsert = typeof segments.$inferInsert;
type SegmentPatch = Partial<
  Pick<SegmentInsert, "name" | "description" | "match">
> & {
  rules?: TargetingRule[];
};
export type SegmentRow = typeof segments.$inferSelect & {
  rules: TargetingRule[];
};

const segmentWithRules = {
  ...getColumns(segments),
  rules: sql<TargetingRule[]>`coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'attribute', ${segmentRules.attribute},
        'operator', ${segmentRules.operator},
        'value', ${segmentRules.value}
      ) order by ${segmentRules.position}
    )
    from ${segmentRules}
    where ${segmentRules.segmentId} = ${segments.id}
  ), '[]'::jsonb)`,
};

function selectSegments(where: SQL | undefined, conn: DbConn = db) {
  return conn.select(segmentWithRules).from(segments).where(where);
}

async function setSegmentRules(
  segmentId: string,
  rules: TargetingRule[],
  conn: DbConn,
): Promise<void> {
  await conn.delete(segmentRules).where(eq(segmentRules.segmentId, segmentId));
  if (rules.length === 0) return;
  await conn.insert(segmentRules).values(
    rules.map((rule, position) => ({
      segmentId,
      position,
      attribute: rule.attribute,
      operator: rule.operator,
      value: rule.value ?? null,
    })),
  );
}

// A segment's audience changes every flag that targets it: bump updatedAt
// so ETags move and SSE clients refetch.
async function touchFlagsForSegment(segmentId: string, conn: DbConn) {
  await conn
    .update(featureFlags)
    .set({ updatedAt: sql`now()` })
    .where(
      inArray(
        featureFlags.id,
        conn
          .select({ id: flagSegments.flagId })
          .from(flagSegments)
          .where(eq(flagSegments.segmentId, segmentId)),
      ),
    );
}

export const segmentDAO = {
  listFlags: (options: {
    projectId: string;
    segmentId: string;
    cursor?: string;
    limit?: number;
  }) =>
    db
      .select({ id: featureFlags.id, key: featureFlags.key })
      .from(flagSegments)
      .innerJoin(featureFlags, eq(featureFlags.id, flagSegments.flagId))
      .innerJoin(segments, eq(segments.id, flagSegments.segmentId))
      .where(
        and(
          eq(segments.id, options.segmentId),
          eq(segments.projectId, options.projectId),
          eq(featureFlags.projectId, options.projectId),
          whereNotNull(lt, featureFlags.id, options.cursor),
        ),
      )
      .orderBy(desc(featureFlags.id))
      .limit(cursorLimit(options.limit)),

  listForFlag: (flagId: string, projectId: string) =>
    db
      .select(segmentWithRules)
      .from(segments)
      .innerJoin(flagSegments, eq(flagSegments.segmentId, segments.id))
      .innerJoin(featureFlags, eq(featureFlags.id, flagSegments.flagId))
      .where(
        and(
          eq(featureFlags.id, flagId),
          eq(featureFlags.projectId, projectId),
          eq(segments.projectId, projectId),
        ),
      )
      .orderBy(flagSegments.position),

  create: (
    data: Omit<SegmentInsert, "id"> & {
      id?: string;
      rules?: TargetingRule[];
    },
  ) =>
    db.transaction(async (tx) => {
      const { rules = [], ...values } = data;
      const created = one(
        await tx.insert(segments).values(values).returning({ id: segments.id }),
      );
      await setSegmentRules(created.id, rules, tx);
      return one(await selectSegments(eq(segments.id, created.id), tx));
    }),

  idsInProject: async (ids: string[], projectId: string, conn: DbConn = db) =>
    (
      await conn
        .select({ id: segments.id })
        .from(segments)
        .where(
          and(inArray(segments.id, ids), eq(segments.projectId, projectId)),
        )
    ).map((row) => row.id),

  // The lock is scoped to the project: a segment of another project is not
  // found (undefined), the same as a missing one.
  update: (id: string, projectId: string, patch: SegmentPatch) =>
    db.transaction(async (tx) => {
      const [locked] = await tx
        .select({ id: segments.id })
        .from(segments)
        .where(and(eq(segments.id, id), eq(segments.projectId, projectId)))
        .for("update");
      if (!locked) return;
      const { rules, ...values } = patch;
      if (Object.keys(values).length > 0)
        await tx.update(segments).set(values).where(eq(segments.id, id));
      if (rules !== undefined) await setSegmentRules(id, rules, tx);
      if (rules !== undefined || values.match !== undefined)
        await touchFlagsForSegment(id, tx);
      return one(await selectSegments(eq(segments.id, id), tx));
    }),

  // One statement deletes the segment and touches every linked flag: its
  // audience changes, so its version must move even when another segment
  // remains. The touch reads flag_segments as it stood before the delete
  // cascades. Returns whether the segment was in the project and went.
  delete: async (id: string, projectId: string) => {
    const deleted = db.$with("deleted").as(
      db
        .delete(segments)
        .where(and(eq(segments.id, id), eq(segments.projectId, projectId)))
        .returning({ id: segments.id }),
    );
    const touched = db.$with("touched").as(
      db
        .update(featureFlags)
        .set({ updatedAt: sql`now()` })
        .where(
          inArray(
            featureFlags.id,
            db
              .select({ id: flagSegments.flagId })
              .from(flagSegments)
              .where(
                inArray(
                  flagSegments.segmentId,
                  db.select({ id: deleted.id }).from(deleted),
                ),
              ),
          ),
        )
        .returning({ id: featureFlags.id }),
    );
    const rows = await db
      .with(deleted, touched)
      .select({ id: deleted.id })
      .from(deleted);
    return rows.length > 0;
  },

  // Each segment carries how many flags target it, so the UI never needs
  // every flag to show it.
  list: (options: { projectId: string; cursor?: string; limit?: number }) =>
    db
      .select({
        ...segmentWithRules,
        flagCount: sql<number>`(
          select count(*)::int from ${flagSegments}
          where ${flagSegments.segmentId} = ${segments.id}
        )`,
      })
      .from(segments)
      .where(
        and(
          eq(segments.projectId, options.projectId),
          whereNotNull(lt, segments.id, options.cursor),
        ),
      )
      .orderBy(desc(segments.id))
      .limit(cursorLimit(options.limit)),
};
