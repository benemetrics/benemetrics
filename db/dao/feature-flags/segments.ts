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
} from "drizzle-orm";
import { projects, activeProjects } from "db/schema/project";
import { cursorLimit, MAX_LIMIT } from "../cursor";
import { whereNotNull } from "db/utils";
import { violatedConstraint } from "db/pg-errors";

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

  // One statement: the active project under a share lock (a project delete
  // waits for it), then the segment and its rules. Undefined when the
  // project is gone or inactive (the route's 404).
  create: async (
    data: Omit<SegmentInsert, "id"> & {
      id?: string;
      rules?: TargetingRule[];
    },
  ) => {
    const [row] = await db.execute<SegmentRow>(sql`
      with project as (
        select id from active_projects where id = ${data.projectId}::uuid for share
      ), saved as (
        insert into segments (id, project_id, name, description, match)
        select coalesce(${data.id ?? null}::uuid, uuidv7()), id, ${data.name},
          ${data.description === undefined ? "" : data.description}, ${data.match ?? "all"}
        from project returning *
      ), inserted_rules as (
        insert into segment_rules (segment_id, position, attribute, operator, value)
        select saved.id, (r.ordinality - 1)::int, r.item->>'attribute', r.item->>'operator', r.item->'value'
        from saved cross join jsonb_array_elements(${JSON.stringify(data.rules ?? [])}::text::jsonb) with ordinality as r(item, ordinality)
        returning position, attribute, operator, value
      )
      select saved.id, saved.project_id as "projectId", saved.name, saved.description, saved.match,
        coalesce((select jsonb_agg(jsonb_build_object('attribute', attribute, 'operator', operator, 'value', value) order by position) from inserted_rules), '[]'::jsonb) as rules
      from saved
    `);
    return row;
  },

  idsInProject: async (ids: string[], projectId: string, conn: DbConn = db) =>
    (
      await conn
        .select({ id: segments.id })
        .from(segments)
        .where(
          and(inArray(segments.id, ids), eq(segments.projectId, projectId)),
        )
    ).map((row) => row.id),

  // The PATCH, in one statement, scoped to the project: a segment of
  // another project is not found (undefined), the same as a missing one.
  // Given rules replace the segment's by position: positions past the new
  // count are deleted, the others upserted (disjoint rows). A new audience
  // (rules or match) bumps every linked flag's updatedAt, so ETags move and
  // SSE clients refetch.
  //
  // Repeatable read, as for featureFlagDAO.update: under read committed two
  // PATCHes at once could each miss the rules the other wrote. Here the
  // second fails on the segment row the first changed (40001) and runs
  // again on the new snapshot.
  update: async (id: string, projectId: string, patch: SegmentPatch) => {
    const hasRules = patch.rules !== undefined;
    const audienceChanged = hasRules || patch.match !== undefined;
    for (let attempt = 1; ; attempt += 1) {
      try {
        const [row] = await db.transaction(
          (tx) =>
            tx.execute<SegmentRow>(sql`
          with saved as (
            update segments s set
              name = coalesce(${patch.name ?? null}::text, s.name),
              description = coalesce(${patch.description ?? null}::text, s.description),
              match = coalesce(${patch.match ?? null}::text, s.match)
            where s.id = ${id}::uuid and s.project_id = ${projectId}::uuid
            returning s.*
          ), rule_input as (
            select r.item, (r.ordinality - 1)::int as position
            from jsonb_array_elements(${JSON.stringify(patch.rules ?? [])}::text::jsonb) with ordinality as r(item, ordinality)
          ), dropped_rules as (
            delete from segment_rules sr using saved
            where ${hasRules} and sr.segment_id = saved.id
              and sr.position >= (select count(*) from rule_input)
          ), upserted_rules as (
            insert into segment_rules (segment_id, position, attribute, operator, value)
            select saved.id, ri.position, ri.item->>'attribute', ri.item->>'operator', ri.item->'value'
            from saved cross join rule_input ri
            on conflict (segment_id, position) do update set attribute = excluded.attribute,
              operator = excluded.operator, value = excluded.value
            returning position, attribute, operator, value
          ), touched as (
            update feature_flags f set updated_at = now(), measurement_version = case when
              exists (select 1 from segments before where before.id = saved.id and before.match is distinct from saved.match)
              or (${hasRules} and coalesce((select jsonb_agg(jsonb_build_object('attribute', sr.attribute, 'operator', sr.operator, 'value', sr.value) order by sr.position) from segment_rules sr where sr.segment_id = saved.id), '[]'::jsonb) is distinct from coalesce((select jsonb_agg(ri.item order by ri.position) from rule_input ri), '[]'::jsonb))
              then gen_random_uuid()::text else f.measurement_version end
            from flag_segments fs, saved
            where ${audienceChanged} and fs.segment_id = saved.id and f.id = fs.flag_id
          )
          select saved.id, saved.project_id as "projectId", saved.name, saved.description, saved.match,
            case when ${hasRules}
              then coalesce((select jsonb_agg(jsonb_build_object('attribute', attribute, 'operator', operator, 'value', value) order by position) from upserted_rules), '[]'::jsonb)
              else coalesce((select jsonb_agg(jsonb_build_object('attribute', sr.attribute, 'operator', sr.operator, 'value', sr.value) order by sr.position) from segment_rules sr where sr.segment_id = saved.id), '[]'::jsonb)
            end as rules
          from saved
        `),
          { isolationLevel: "repeatable read" },
        );
        return row;
      } catch (error) {
        if (attempt < 3 && violatedConstraint(error, "40001")) continue;
        throw error;
      }
    }
  },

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
        .set({ updatedAt: sql`now()`, measurementVersion: sql`gen_random_uuid()::text` })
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

  // The project delete job's step: up to 200 of a deleted project's
  // segments, with their rules and flag links (cascade). Returns their ids,
  // none once all are gone; a live project's segments are never taken.
  deleteByProject: (projectId: string) =>
    db
      .delete(segments)
      .where(
        inArray(
          segments.id,
          db
            .select({ id: segments.id })
            .from(segments)
            .where(
              and(
                eq(segments.projectId, projectId),
                sql`exists (select 1 from ${projects} where ${projects.id} = ${projectId} and not ${projects.active})`,
              ),
            )
            .limit(MAX_LIMIT),
        ),
      )
      .returning({ id: segments.id }),
};
