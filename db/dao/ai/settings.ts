import { db } from "db";
import { and, asc, eq, gt, isNotNull, sql } from "drizzle-orm";
import { appAiSettings } from "db/schema/ai";
import { activeApps } from "db/schema/apps";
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
        sendSource: appAiSettings.sendSource,
      })
      .from(appAiSettings)
      .where(eq(appAiSettings.appId, appId))
      .then(
        ([row]) =>
          row ?? { dailyLimit: null, autoMinRate: null, sendSource: true },
      ),

  set: (appId: string, settings: AiSettings): Promise<AiSettings | undefined> =>
    db
      .insert(appAiSettings)
      .select(
        db
          .select({
            appId: activeApps.id,
            dailyLimit: sql<number | null>`${settings.dailyLimit}::integer`.as("daily_limit"),
            autoMinRate: sql<number | null>`${settings.autoMinRate}::real`.as("auto_min_rate"),
            sendSource: sql<boolean>`${settings.sendSource}::boolean`.as("send_source"),
          })
          .from(activeApps)
          .where(eq(activeApps.id, appId))
          .for("no key update"),
      )
      .onConflictDoUpdate({
        target: appAiSettings.appId,
        set: settings,
      })
      .returning({
        dailyLimit: appAiSettings.dailyLimit,
        autoMinRate: appAiSettings.autoMinRate,
        sendSource: appAiSettings.sendSource,
      })
      .then(([row]) => row),

  listAuto: (after?: string) => {
    const today = new Date().toISOString().slice(0, 10);
    const used = sql<number>`case when ${appAiSettings.quotaDay} = ${today} then ${appAiSettings.quotaUsed} else 0 end`;
    const remaining = sql<number>`${appAiSettings.dailyLimit} - ${used}`;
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
          gt(appAiSettings.dailyLimit, used),
        ),
      )
      .orderBy(asc(appAiSettings.appId))
      .limit(MAX_LIMIT);
  },
};
