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
  count,
  desc,
  eq,
  exists,
  getColumns,
  gte,
  inArray,
  lt,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { QueryBuilder } from "drizzle-orm/pg-core";
import { projects } from "db/schema/project";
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

const qb = new QueryBuilder();

const segmentWithRules = {
  ...getColumns(segments),
  rules: sql<TargetingRule[]>`coalesce(${qb
    .select({
      rules: sql`jsonb_agg(jsonb_build_object('attribute', ${segmentRules.attribute}, 'operator', ${segmentRules.operator}, 'value', ${segmentRules.value}) order by ${segmentRules.position})`,
    })
    .from(segmentRules)
    .where(eq(segmentRules.segmentId, segments.id))}, '[]'::jsonb)`,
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
      .orderBy(flagSegments.position)
      .limit(MAX_LIMIT),

  create: async (
    data: Omit<SegmentInsert, "id"> & {
      id?: string;
      rules?: TargetingRule[];
    },
  ) => {
    const project = db.$with("project").as(
      db
        .select({ id: projects.id })
        .from(projects)
        .where(and(eq(projects.id, data.projectId), eq(projects.active, true)))
        .for("share"),
    );
    const saved = db.$with("saved").as(
      db
        .insert(segments)
        .select(
          db
            .select({
              id: data.id ? sql<string>`${data.id}::uuid`.as("id") : sql<string>`uuidv7()`.as("id"),
              projectId: project.id,
              name: sql<string>`${data.name}::text`.as("name"),
              description: sql<string>`${data.description ?? ""}::text`.as("description"),
              match: sql<"all" | "any">`${data.match ?? "all"}::text`.as("match"),
            })
            .from(project),
        )
        .returning(),
    );
    const ruleInput = db.$with("rule_input").as(
      db
        .select({
          item: sql`jsonb_array_elements(${JSON.stringify((data.rules ?? []).map((rule, position) => ({ ...rule, position })))}::text::jsonb)`.as("item"),
        })
        .from(project),
    );
    const insertedRules = db.$with("inserted_rules").as(
      db
        .insert(segmentRules)
        .select(
          db
            .select({
              segmentId: saved.id,
              position: sql<number>`(${ruleInput.item}->>'position')::int`.as("position"),
              attribute: sql<string>`${ruleInput.item}->>'attribute'`.as("attribute"),
              operator: sql<string>`${ruleInput.item}->>'operator'`.as("operator"),
              value: sql`${ruleInput.item}->'value'`.as("value"),
            })
            .from(saved)
            .crossJoin(ruleInput),
        )
        .returning({
          position: segmentRules.position,
          attribute: segmentRules.attribute,
          operator: segmentRules.operator,
          value: segmentRules.value,
        }),
    );
    const [row] = await db
      .with(project, saved, ruleInput, insertedRules)
      .select({
        id: saved.id,
        projectId: saved.projectId,
        name: saved.name,
        description: saved.description,
        match: saved.match,
        rules: sql<TargetingRule[]>`coalesce(${db
          .select({
            rules: sql`jsonb_agg(jsonb_build_object('attribute', ${insertedRules.attribute}, 'operator', ${insertedRules.operator}, 'value', ${insertedRules.value}) order by ${insertedRules.position})`,
          })
          .from(insertedRules)}, '[]'::jsonb)`,
      })
      .from(saved);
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
        .limit(MAX_LIMIT)
    ).map((row) => row.id),

  update: async (id: string, projectId: string, patch: SegmentPatch) => {
    const rules = (patch.rules ?? []).map((rule, position) => ({ ...rule, position }));
    const saved = db.$with("saved").as(
      db
        .update(segments)
        .set({
          name: patch.name ?? segments.name,
          description: patch.description ?? segments.description,
          match: patch.match ?? segments.match,
        })
        .where(and(eq(segments.id, id), eq(segments.projectId, projectId)))
        .returning(),
    );
    const ruleInput = db.$with("rule_input").as(
      db
        .select({
          item: sql`jsonb_array_elements(${JSON.stringify(rules)}::text::jsonb)`.as("item"),
        })
        .from(segments)
        .where(eq(segments.id, id)),
    );
    const upsertedRules = db.$with("upserted_rules").as(
      db
        .insert(segmentRules)
        .select(
          db
            .select({
              segmentId: saved.id,
              position: sql<number>`(${ruleInput.item}->>'position')::int`.as("position"),
              attribute: sql<string>`${ruleInput.item}->>'attribute'`.as("attribute"),
              operator: sql<string>`${ruleInput.item}->>'operator'`.as("operator"),
              value: sql`${ruleInput.item}->'value'`.as("value"),
            })
            .from(saved)
            .crossJoin(ruleInput),
        )
        .onConflictDoUpdate({
          target: [segmentRules.segmentId, segmentRules.position],
          set: {
            attribute: sql`excluded.attribute`,
            operator: sql`excluded.operator`,
            value: sql`excluded.value`,
          },
        })
        .returning({
          position: segmentRules.position,
          attribute: segmentRules.attribute,
          operator: segmentRules.operator,
          value: segmentRules.value,
        }),
    );
    const droppedRules = db.$with("dropped_rules").as(
      db
        .delete(segmentRules)
        .where(
          and(
            inArray(segmentRules.segmentId, db.select({ id: saved.id }).from(saved)),
            gte(segmentRules.position, rules.length),
          ),
        )
        .returning({ position: segmentRules.position }),
    );
    const changed = [
      patch.match === undefined
        ? undefined
        : exists(
            db
              .select({ id: segments.id })
              .from(segments)
              .where(and(eq(segments.id, id), ne(segments.match, patch.match))),
          ),
      patch.rules === undefined
        ? undefined
        : sql`coalesce(${db
            .select({
              rules: sql`jsonb_agg(jsonb_build_object('attribute', ${segmentRules.attribute}, 'operator', ${segmentRules.operator}, 'value', ${segmentRules.value}) order by ${segmentRules.position})`,
            })
            .from(segmentRules)
            .where(eq(segmentRules.segmentId, id))}, '[]'::jsonb) is distinct from coalesce(${db
            .select({
              rules: sql`jsonb_agg(jsonb_build_object('attribute', ${ruleInput.item}->'attribute', 'operator', ${ruleInput.item}->'operator', 'value', ${ruleInput.item}->'value') order by (${ruleInput.item}->>'position')::int)`,
            })
            .from(ruleInput)}, '[]'::jsonb)`,
    ];
    const touched = db.$with("touched").as(
      db
        .update(featureFlags)
        .set({
          updatedAt: sql`now()`,
          measurementVersion: sql`case when ${or(...changed)} then gen_random_uuid()::text else ${featureFlags.measurementVersion} end`,
        })
        .where(
          inArray(
            featureFlags.id,
            db
              .select({ id: flagSegments.flagId })
              .from(flagSegments)
              .where(inArray(flagSegments.segmentId, db.select({ id: saved.id }).from(saved))),
          ),
        )
        .returning({ id: featureFlags.id }),
    );
    const writes = [
      ...(patch.rules === undefined ? [] : [ruleInput, droppedRules, upsertedRules]),
      ...(patch.rules === undefined && patch.match === undefined ? [] : [touched]),
    ];
    for (let attempt = 1; ; attempt += 1) {
      try {
        const [row] = await db.transaction(
          (tx) =>
            tx
              .with(saved, ...writes)
              .select({
                id: saved.id,
                projectId: saved.projectId,
                name: saved.name,
                description: saved.description,
                match: saved.match,
                rules: sql<TargetingRule[]>`coalesce(${
                  patch.rules === undefined
                    ? db
                        .select({
                          rules: sql`jsonb_agg(jsonb_build_object('attribute', ${segmentRules.attribute}, 'operator', ${segmentRules.operator}, 'value', ${segmentRules.value}) order by ${segmentRules.position})`,
                        })
                        .from(segmentRules)
                        .where(eq(segmentRules.segmentId, saved.id))
                    : db
                        .select({
                          rules: sql`jsonb_agg(jsonb_build_object('attribute', ${upsertedRules.attribute}, 'operator', ${upsertedRules.operator}, 'value', ${upsertedRules.value}) order by ${upsertedRules.position})`,
                        })
                        .from(upsertedRules)
                }, '[]'::jsonb)`,
              })
              .from(saved),
          { isolationLevel: "repeatable read" },
        );
        return row;
      } catch (error) {
        if (attempt < 3 && violatedConstraint(error, "40001")) continue;
        throw error;
      }
    }
  },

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

  list: (options: { projectId: string; cursor?: string; limit?: number }) =>
    db
      .select({
        ...segmentWithRules,
        flagCount: sql<number>`${db
          .select({ count: count() })
          .from(flagSegments)
          .where(eq(flagSegments.segmentId, segments.id))}`.mapWith(Number),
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
      .returning({ id: segments.id }),
};
