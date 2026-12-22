import { chCommand, chQuery } from "../client";
import { clickhouseConfig } from "../config";
import { raw } from "../params";
import { events, issueEvents, issueStats } from "../schema/events";
import { llmCalls, llmHourly } from "../schema/llm-calls";
import { llmScores } from "../schema/llm-scores";
import { metrics } from "../schema/metrics";
import {
  DEFAULT_EVENTS_TTL,
  ttlExpression,
  type TtlUnit,
} from "../schema/table";

interface EventsTtl {
  table: string;
  expression: string;
  interval: { amount: number; unit: TtlUnit } | null;
}

async function readTtl(): Promise<EventsTtl> {
  const [table] = await chQuery<{ create_table_query: string }>(
    raw(
      `SELECT create_table_query
         FROM system.tables
        WHERE database = {database:String} AND name = {name:String}`,
      { database: clickhouseConfig.database, name: events.name },
    ),
  );
  if (!table) {
    return { table: events.name, expression: "", interval: null };
  }
  const match = /\bTTL\s+(.+?)(?=\s+SETTINGS\b|\s*$)/is.exec(
    table.create_table_query,
  );
  if (!match) {
    return { table: events.name, expression: "", interval: null };
  }
  const expression = match[1]!.trim();
  const interval = /toInterval(Month|Week|Day|Year)\((\d+)\)/i.exec(expression);
  return {
    table: events.name,
    expression,
    interval: interval
      ? {
          amount: Number(interval[2]),
          unit: interval[1]!.toLowerCase() as TtlUnit,
        }
      : null,
  };
}

export const retentionDAO = {
  read: readTtl,

  /**
   * Applies one lifetime to the store tables. `amount = 0` removes the
   * TTL entirely; boot will not reseed it because the migration is recorded
   * as applied.
   */
  async set(
    amount: number,
    unit: TtlUnit = DEFAULT_EVENTS_TTL.unit,
  ): Promise<EventsTtl> {
    const expression = amount > 0 ? ttlExpression(amount, unit) : null;
    for (const table of [events, metrics, issueEvents, llmCalls, llmScores, llmHourly, issueStats]) {
      await chCommand(
        raw(
          expression
            ? `ALTER TABLE ${table.qualifiedName} MODIFY TTL ${expression}`
            : `ALTER TABLE ${table.qualifiedName} REMOVE TTL`,
        ),
      );
    }
    return readTtl();
  },

  /**
   * Deletes an app's rows from the store tables now, not at expiry.
   * A mutation, not a lightweight DELETE: it rewrites the parts, so their
   * projections stay mergeable (0014). It runs in the background.
   */
  async purgeApp(projectId: string, appId: string): Promise<void> {
    for (const table of [events, metrics, issueEvents, llmCalls, llmScores, llmHourly, issueStats]) {
      await chCommand(
        raw(
          `ALTER TABLE ${table.qualifiedName} DELETE
            WHERE projectId = {projectId:String} AND appId = {appId:String}`,
          { projectId, appId },
        ),
      );
    }
  },

  /** Deletes a whole project's rows, as `purgeApp` does an app's. */
  async purgeProject(projectId: string): Promise<void> {
    for (const table of [events, metrics, issueEvents, llmCalls, llmScores, llmHourly, issueStats]) {
      await chCommand(
        raw(
          `ALTER TABLE ${table.qualifiedName} DELETE
            WHERE projectId = {projectId:String}`,
          { projectId },
        ),
      );
    }
  },
};

const UNIT_MS: Record<TtlUnit, number> = {
  day: 86_400_000,
  week: 604_800_000,
  month: 2_592_000_000,
  year: 31_536_000_000,
};

export async function retentionCutoff(): Promise<string> {
  const { interval } = await readTtl();
  if (!interval) return new Date(0).toISOString();
  return new Date(
    Date.now() - UNIT_MS[interval.unit] * interval.amount,
  ).toISOString();
}
