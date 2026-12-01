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
import { one } from "db/utils";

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

  findById: (id: string) =>
    selectSegments(eq(segments.id, id))
      .limit(1)
      .then(([row]) => row),

  idsInProject: async (ids: string[], projectId: string, conn: DbConn = db) =>
    (
      await conn
        .select({ id: segments.id })
        .from(segments)
        .where(
          and(inArray(segments.id, ids), eq(segments.projectId, projectId)),
        )
    ).map((row) => row.id),

  listForScope: (projectId: string) =>
    selectSegments(eq(segments.projectId, projectId)),

  update: (id: string, patch: SegmentPatch) =>
    db.transaction(async (tx) => {
      const [locked] = await tx
        .select({ id: segments.id })
        .from(segments)
        .where(eq(segments.id, id))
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

  delete: (id: string, projectIds: string[]) =>
    db.transaction(async (tx) => {
      if (projectIds.length === 0) return;
      const [target] = await tx
        .select({ id: segments.id })
        .from(segments)
        .where(
          and(eq(segments.id, id), inArray(segments.projectId, projectIds)),
        )
        .limit(1);
      if (!target) return;
      // Every linked flag changes audience, so its version must move even
      // when another segment remains.
      await touchFlagsForSegment(id, tx);
      await tx.delete(segments).where(eq(segments.id, id));
    }),

  list: async (options?: {
    projectId?: string | null;
    projectIds?: string[];
    cursor?: string;
    limit?: number;
  }) => {
    const limit = cursorLimit(options?.limit);
    const conditions = [];
    if (options?.projectId) {
      conditions.push(eq(segments.projectId, options.projectId));
    } else if (options?.projectIds) {
      if (options.projectIds.length === 0) return [];
      conditions.push(inArray(segments.projectId, options.projectIds));
    }
    if (options?.cursor) {
      conditions.push(lt(segments.id, options.cursor));
    }

    return await selectSegments(
      conditions.length > 0 ? and(...conditions) : undefined,
    )
      .orderBy(desc(segments.id))
      .limit(limit);
  },
};
