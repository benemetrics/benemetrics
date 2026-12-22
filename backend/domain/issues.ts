import { issueDAO } from "db/dao/issues";
import { MAX_LIMIT } from "db/dao/cursor";
import { issueEventsDAO, type IssueListRow } from "clickhouse";
import { status } from "elysia";
import { type as arktype } from "arktype";
import { ISSUE_STATUSES, type IssueStatus } from "shared/issues";
import { cached, keys } from "../cache";
import { stringArray } from "./route-schemas";

export const PAGE_SIZE = 20;
const BATCH_SIZE = 100;

const issueStatus = arktype.enumerated(...ISSUE_STATUSES);

const statusArray = issueStatus
  .or(issueStatus.array())
  .pipe((value) => (Array.isArray(value) ? value : [value]));

export const issueFiltersSchema = arktype({
  statuses: statusArray.optional(),
  excludedStatuses: statusArray.optional(),
  levels: stringArray.optional(),
  excludedLevels: stringArray.optional(),
  environments: stringArray.optional(),
  excludedEnvironments: stringArray.optional(),
  users: stringArray.optional(),
  excludedUsers: stringArray.optional(),
  releases: stringArray.optional(),
  excludedReleases: stringArray.optional(),
  tags: stringArray.optional(),
  excludedTags: stringArray.optional(),
  types: stringArray.optional(),
  excludedTypes: stringArray.optional(),
  text: stringArray.optional(),
  excludedText: stringArray.optional(),
  after: "string.date.iso?",
  until: "string.date.iso?",
  timesSeenMin: "string.integer.parse?",
  timesSeenMax: "string.integer.parse?",
  sort: "'new' | 'frequent' | 'first-seen' | 'users'?",
  cursor: "string?",
  limit: "string.integer.parse?",
}).onUndeclaredKey("reject");

const issueCursor = arktype({ value: "string", fingerprint: "string" });

// A cursor is an opaque client value: anything that does not decode to the
// shape `encodeCursor` writes, with a value the sort can compare, is a 400
// rather than a failed ClickHouse query.
function decodeCursor(
  cursor: string | undefined,
  sort: string,
): { value: string; fingerprint: string } | undefined {
  if (!cursor) return undefined;
  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(cursor, "base64").toString("utf8"));
  } catch {}
  const parsed = issueCursor(decoded);
  if (
    parsed instanceof arktype.errors ||
    (sort === "frequent" || sort === "users"
      ? !/^\d+$/.test(parsed.value)
      : Number.isNaN(Date.parse(parsed.value)))
  )
    throw status(400, { error: "Invalid cursor" });
  return parsed;
}

function encodeCursor(row: IssueListRow, sort: string): string {
  const value =
    sort === "frequent"
      ? String(row.event_count)
      : sort === "users"
        ? String(row.user_count)
        : sort === "first-seen"
          ? row.first_seen
          : row.last_seen;
  return Buffer.from(
    JSON.stringify({ value, fingerprint: row.fingerprint }),
  ).toString("base64");
}

interface IssueRecord {
  id: string;
  appId: string;
  fingerprint: string;
  title: string;
  culprit: string | null;
  level: string;
  type: string;
  firstRelease: string | null;
  lastRelease: string | null;
  tags: string;
  status: IssueStatus;
  resolvedAt: string | null;
  eventCount: number;
  userCount: number;
  firstSeen: string;
  lastSeen: string;
  latestEventId: string | null;
}

function mergeIssue(
  row: IssueListRow,
  issue: {
    id: string;
    appId: string;
    fingerprint: string;
    status: IssueStatus;
    resolvedAt: string | null;
  },
): IssueRecord {
  return {
    id: issue.id,
    appId: issue.appId,
    fingerprint: issue.fingerprint,
    title: row.latest_title,
    culprit: row.latest_culprit,
    level: row.latest_level,
    type: row.latest_type,
    firstRelease: row.first_release || null,
    lastRelease: row.last_release,
    tags: JSON.stringify(
      Array.isArray(row.latest_tags)
        ? Object.fromEntries(row.latest_tags)
        : (row.latest_tags ?? {}),
    ),
    status: issue.status,
    resolvedAt: issue.resolvedAt,
    eventCount: Number(row.event_count),
    userCount: Number(row.user_count),
    firstSeen: new Date(row.first_seen).toISOString(),
    lastSeen: new Date(row.last_seen).toISOString(),
    latestEventId: row.latest_event_id,
  };
}

export async function listIssues(
  appId: string,
  query: typeof issueFiltersSchema.infer,
) {
  const { sort, cursor, limit, ...filter } = query;
  const pageSize = Math.min(Math.max(limit ?? PAGE_SIZE, 1), 100);
  const sortValue = sort ?? "new";
  const collected: IssueRecord[] = [];
  const includedStatuses = new Set(filter.statuses ?? []);
  const excludedStatuses = new Set(filter.excludedStatuses ?? []);
  const statusAllowed = (status: IssueStatus) =>
    (includedStatuses.size === 0 || includedStatuses.has(status)) &&
    !excludedStatuses.has(status);
  // The status lives in Postgres, not ClickHouse: pre-resolve the
  // matching fingerprints so the event scan covers only them. The read is
  // capped at 200: a full page may be cut short, so then the scan filters
  // after pagination instead, and pages can come back short. The in-loop
  // check below stays as the safety net.
  const statusMatches =
    includedStatuses.size > 0 || excludedStatuses.size > 0
      ? await issueDAO.findFingerprintsByStatus(appId, {
          included: filter.statuses,
          excluded: filter.excludedStatuses,
        })
      : undefined;
  const statusFingerprints =
    statusMatches && statusMatches.length < MAX_LIMIT
      ? statusMatches
      : undefined;
  if (statusFingerprints?.length === 0) {
    return { data: [], meta: { sort: sortValue } };
  }
  let nextCursor: string | undefined;
  let after = decodeCursor(cursor, sortValue);

  for (let batchIndex = 0; batchIndex < 5; batchIndex += 1) {
    const batch = await issueEventsDAO.list({
      appId,
      filter,
      sort: sortValue,
      cursor: after,
      fingerprints: statusFingerprints,
      limit: BATCH_SIZE,
    });
    if (batch.length === 0) {
      nextCursor = undefined;
      break;
    }

    const byFingerprint = new Map(
      (
        await issueDAO.findByIdentity(
          appId,
          batch.map((row) => row.fingerprint),
        )
      ).map((issue) => [issue.fingerprint, issue]),
    );
    let lastIncluded: IssueListRow | undefined;
    for (const row of batch) {
      if (collected.length >= pageSize) break;
      const issue = byFingerprint.get(row.fingerprint);
      if (!issue || !statusAllowed(issue.status)) continue;
      collected.push(mergeIssue(row, issue));
      lastIncluded = row;
    }
    if (collected.length >= pageSize) {
      nextCursor = encodeCursor(lastIncluded!, sortValue);
      break;
    }
    if (batch.length < BATCH_SIZE) {
      nextCursor = undefined;
      break;
    }
    const batchCursor = encodeCursor(batch.at(-1)!, sortValue);
    nextCursor = batchCursor;
    after = decodeCursor(batchCursor, sortValue);
  }

  return {
    data: collected,
    meta: { sort: sortValue, nextCursor },
  };
}

// An issue's fingerprint never changes, so the issue-scoped reads look it up
// from the cache instead of querying Postgres before ClickHouse.
export const issueFingerprint = async (appId: string, id: string) =>
  (await cached(keys.issues(appId), { [id]: async () => (await issueDAO.findById(id, appId))?.fingerprint }))[id];

export async function findIssue(
  appId: string,
  id: string,
): Promise<IssueRecord | undefined> {
  const issue = await issueDAO.findById(id, appId);
  if (!issue) return undefined;
  const [row] = await issueEventsDAO.list({
    appId,
    filter: {},
    fingerprint: issue.fingerprint,
    limit: 1,
  });
  if (!row) {
    return {
      ...issue,
      title: issue.fingerprint,
      culprit: "",
      level: "error",
      type: "message",
      firstRelease: null,
      lastRelease: null,
      tags: "{}",
      eventCount: 0,
      userCount: 0,
      firstSeen: issue.lastSeen,
      latestEventId: null,
    };
  }
  return mergeIssue(row, issue);
}
