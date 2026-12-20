import { issueEvents } from "../schema/events";
import type { ClickHouseMigration } from "./types";

// One argMin state per issue and part, so the releases page finds each
// issue's first release without reading every issue event. The state is the
// same whether duplicates are merged or not; see migration 0015 for why
// merges must rebuild projections.
export const migration: ClickHouseMigration = {
  name: "0020_issue_first_release_projection",
  statements: () => [
    `ALTER TABLE ${issueEvents.qualifiedName} MODIFY SETTING deduplicate_merge_projection_mode = 'rebuild'`,
    `ALTER TABLE ${issueEvents.qualifiedName} ADD PROJECTION IF NOT EXISTS first_release (SELECT appId, fingerprint, argMin(release, tuple(receivedAt, eventId)) GROUP BY appId, fingerprint)`,
    `ALTER TABLE ${issueEvents.qualifiedName} MATERIALIZE PROJECTION first_release`,
  ],
};
