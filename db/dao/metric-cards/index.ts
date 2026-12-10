import { db } from "db";
import { metricCards, metricCardPublicFields } from "db/schema/metric-cards";
import { asc, eq } from "drizzle-orm";

export const metricCardDAO = {
  list: (appId: string) =>
    db
      .select(metricCardPublicFields)
      .from(metricCards)
      .where(eq(metricCards.appId, appId))
      .orderBy(asc(metricCards.position), asc(metricCards.id)),
};
