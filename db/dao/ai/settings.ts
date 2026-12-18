import { db } from "db";
import { and, asc, eq, gt, isNotNull, sql } from "drizzle-orm";
import { appAiSettings, issueSuggestions } from "db/schema/ai";
import { activeApps } from "db/schema/apps";
import { issues } from "db/schema/issues";
import { activeProjects } from "db/schema/project";
import type { AiSettings } from "shared/ai";
import { whereNotNull } from "db/utils";
import { MAX_LIMIT } from "../cursor";

export const appAiSettingsDAO = {
  find: (appId: string): Promise<AiSettings> =>
    db
      .select({
        dailyLimit: appAiSettings.dailyLimit,
        autoMinRate: appAiSettings.autoMinRate,
      })
      .from(appAiSettings)
      .where(eq(appAiSettings.appId, appId))
      .then(([row]) => row ?? { dailyLimit: null, autoMinRate: null }),

  set: (appId: string, settings: AiSettings): Promise<AiSettings | undefined> =>
    db
      .insert(appAiSettings)
      .select(
        db
          .select({
            appId: activeApps.id,
            dailyLimit: sql<number | null>`${settings.dailyLimit}::integer`.as(
              "daily_limit",
            ),
            autoMinRate: sql<number | null>`${settings.autoMinRate}::real`.as(
              "auto_min_rate",
            ),
          })
          .from(activeApps)
          .where(eq(activeApps.id, appId))
          .for("no key update"),
      )
      .onConflictDoUpdate({
        target: appAiSettings.appId,
        set: {
          dailyLimit: sql`excluded.daily_limit`,
          autoMinRate: sql`excluded.auto_min_rate`,
        },
      })
      .returning({
        dailyLimit: appAiSettings.dailyLimit,
        autoMinRate: appAiSettings.autoMinRate,
      })
      .then(([row]) => row),

  listAuto: (after?: string) => {
    const remaining = sql<number>`${appAiSettings.dailyLimit} - (select count(*)::int from ${issueSuggestions} inner join ${issues} on ${issues.id} = ${issueSuggestions.issueId} where ${issues.appId} = ${appAiSettings.appId} and ${issueSuggestions.createdAt} >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc'))`;
    return db
      .select({
        appId: appAiSettings.appId,
        projectId: activeApps.projectId,
        autoMinRate: sql<number>`${appAiSettings.autoMinRate}`,
        remaining,
      })
      .from(appAiSettings)
      .innerJoin(activeApps, eq(activeApps.id, appAiSettings.appId))
      .innerJoin(activeProjects, eq(activeProjects.id, activeApps.projectId))
      .where(
        and(
          isNotNull(appAiSettings.autoMinRate),
          whereNotNull(gt, appAiSettings.appId, after),
          sql`${remaining} > 0`,
        ),
      )
      .orderBy(asc(appAiSettings.appId))
      .limit(MAX_LIMIT);
  },
};
