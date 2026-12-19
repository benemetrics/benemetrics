import { sql, type SQLWrapper } from "drizzle-orm";
import { appAiSettings, issueSuggestions } from "db/schema/ai";
import { issues } from "db/schema/issues";

// Seed today's reservations on the first write after upgrade.
export function legacyQuotaIssues(appId: SQLWrapper, at: SQLWrapper) {
  return sql`array(
    select ${issueSuggestions.issueId}
      from ${issueSuggestions}
      join ${issues} on ${issues.id} = ${issueSuggestions.issueId}
     where ${issues.appId} = ${appId}
       and ${issueSuggestions.createdAt} >= date_trunc('day', ${at}, 'UTC')
       and ${issueSuggestions.createdAt} < date_trunc('day', ${at}, 'UTC') + interval '24 hours'
  )`;
}

export function quotaIssuesAt(appId: SQLWrapper, at: SQLWrapper) {
  return sql`case
    when ${appAiSettings.quotaAt} is null then ${legacyQuotaIssues(appId, at)}
    when ${appAiSettings.quotaAt} >= date_trunc('day', ${at}, 'UTC')
      then ${appAiSettings.quotaIssueIds}
    else '{}'::uuid[]
  end`;
}
