import { issueDAO } from "db/dao/issues";
import { issueEventsDAO, retentionCutoff, type IssueListRow } from "clickhouse";
import {
  assertInScope,
  assertWritable,
  isMutation,
  withPermissions,
} from "../auth";
import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { cursorQuery, stringArray } from "../domain/route-schemas";

const PAGE_SIZE = 20;
const BATCH_SIZE = 100;
const MAX_BATCHES = 5;

const issueFiltersSchema = arktype({
  statuses: stringArray.optional(),
  excludedStatuses: stringArray.optional(),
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

const appParams = arktype({ appId: "string.uuid" });
const issueParams = arktype({ appId: "string.uuid", id: "string.uuid" });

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

function mergeIssue(
  row: IssueListRow,
  issue: {
    id: string;
    appId: string;
    fingerprint: string;
    status: string;
    resolvedAt: string | null;
    firstRelease: string | null;
  },
) {
  return {
    id: issue.id,
    appId: issue.appId,
    fingerprint: issue.fingerprint,
    title: row.latest_title,
    culprit: row.latest_culprit,
    level: row.latest_level,
    type: row.latest_type,
    firstRelease: issue.firstRelease,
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

export const issueRoutes = new Elysia({ prefix: "/apps" })
  .use(withPermissions)
  .group("/:appId/issues", (app) =>
    app
      .onBeforeHandle(({ params: { appId }, perms, request }) => {
        assertInScope(appId, perms.appIds);
        if (isMutation(request)) assertWritable(appId, perms.writableAppIds);
      })
      .onAfterHandle(({ response, set }) => {
        if (response === undefined) set.status = 404;
      })
      .get(
        "/",
        async ({ params: { appId }, query }) => {
          const { sort, cursor, limit, ...filter } = query;
          const cutoff = await retentionCutoff();
          const pageSize = Math.min(limit ?? PAGE_SIZE, 100);
          const sortValue = sort ?? "new";
          const collected: ReturnType<typeof mergeIssue>[] = [];
          const includedStatuses = new Set(filter.statuses ?? []);
          const excludedStatuses = new Set(filter.excludedStatuses ?? []);
          const statusAllowed = (status: string) =>
            (includedStatuses.size === 0 || includedStatuses.has(status)) &&
            !excludedStatuses.has(status);
          // The status lives in Postgres, not ClickHouse: pre-resolve the
          // matching fingerprints so the event scan covers only them. They
          // travel as URL parameters, so the pre-filter is capped at 500;
          // past the cap the scan filters after pagination and pages can come
          // back short. The in-loop check below stays as the safety net.
          const statusMatches =
            includedStatuses.size > 0 || excludedStatuses.size > 0
              ? await issueDAO.findFingerprintsByStatus(appId, {
                  included: filter.statuses,
                  excluded: filter.excludedStatuses,
                  limit: 501,
                })
              : undefined;
          const statusFingerprints =
            statusMatches && statusMatches.length <= 500
              ? statusMatches
              : undefined;
          if (statusFingerprints?.length === 0) {
            return { data: [], meta: { sort: sortValue } };
          }
          let nextCursor: string | undefined;
          let after = decodeCursor(cursor, sortValue);

          for (let batchIndex = 0; batchIndex < MAX_BATCHES; batchIndex += 1) {
            const batch = await issueEventsDAO.list({
              appId,
              cutoff,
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
        },
        {
          params: appParams,
          query: issueFiltersSchema,
        },
      )
      .get(
        "/counts",
        async ({ params: { appId } }) =>
          issueDAO.countByStatus(appId, await retentionCutoff()),
        { params: appParams },
      )
      .get(
        "/:id",
        async ({ params: { appId, id } }) => {
          const issue = await issueDAO.findById(id, appId);
          if (!issue) return undefined;
          const [row] = await issueEventsDAO.list({
            appId,
            cutoff: await retentionCutoff(),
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
              lastRelease: null,
              tags: "{}",
              eventCount: 0,
              userCount: 0,
              firstSeen: issue.lastSeen,
              latestEventId: null,
            };
          }
          return mergeIssue(row, issue);
        },
        { params: issueParams },
      )
      .get(
        "/:id/events",
        async ({ params: { appId, id }, query }) => {
          const issue = await issueDAO.findById(id, appId);
          if (!issue) return undefined;
          return {
            data: await issueEventsDAO.timeline({
              appId,
              fingerprint: issue.fingerprint,
              cursor: query.cursor,
              limit: query.limit ?? PAGE_SIZE,
            }),
          };
        },
        { params: issueParams, query: cursorQuery },
      )
      .patch(
        "/:id",
        async ({ params: { appId, id }, body }) => {
          if (!(await issueDAO.findById(id, appId))) return undefined;
          return issueDAO.update(id, appId, {
            status: body.status,
            resolvedAt:
              body.status === "resolved" ? new Date().toISOString() : null,
          });
        },
        {
          params: issueParams,
          body: arktype({
            status: "'unresolved' | 'resolved' | 'ignored'",
          }),
        },
      ),
  );
