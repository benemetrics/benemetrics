import { expect, it } from "bun:test";
import { issueEventsDAO } from "clickhouse";

it("ranks recent distinct error occurrences and pages within an app", async () => {
  const appId = crypto.randomUUID();
  await issueEventsDAO.insert([
    ...Array.from({ length: 30 }, () => event("a", 5)),
    ...Array.from({ length: 6 }, () => event("b", 10)),
    ...Array.from({ length: 40 }, () => event("old", 20)),
    ...Array.from({ length: 30 }, () => event("warning", 5, "warning")),
    ...Array.from({ length: 30 }, () => event("other", 5, "error", "other-app")),
  ]);

  expect(await issueEventsDAO.busy({ appId, minRate: 1 })).toEqual([
    { fingerprint: "a", count: 30 },
  ]);
  const options = { appId, minRate: 0.4 };
  const expected = [{ fingerprint: "a", count: 30 }, { fingerprint: "b", count: 6 }];
  expect(await issueEventsDAO.busy(options)).toEqual(expected);
  const [cursor] = await issueEventsDAO.busy({ ...options, limit: 1 });
  expect(cursor).toEqual(expected[0]);
  expect(await issueEventsDAO.busy({ ...options, cursor })).toEqual(expected.slice(1));

  function event(fingerprint: string, minutesAgo: number, level = "error", scope: string = appId) {
    const eventId = crypto.randomUUID();
    return {
      appId: scope, projectId: appId, eventId, messageId: eventId, fingerprint,
      title: fingerprint, culprit: "", type: "error", level, release: "",
      environment: "", user: "", replayId: "", tags: {},
      receivedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    };
  }
});

it("finds the newest envelope ID and culprit from the same occurrence", async () => {
  const appId = crypto.randomUUID();
  const projectId = crypto.randomUUID();
  const fingerprint = "distinct-envelope-id";
  const occurrence = {
    projectId, appId, fingerprint, type: "error", level: "error",
    title: "Error", release: "", environment: "", user: "", replayId: "", tags: {},
  };
  await issueEventsDAO.insert([
    {
      ...occurrence, eventId: "old-payload", messageId: "old-envelope", culprit: "old.ts",
      receivedAt: "2026-12-18T10:00:00.000Z",
    },
    {
      ...occurrence, eventId: "new-payload", messageId: "new-envelope", culprit: "new.ts",
      receivedAt: "2026-12-18T10:01:00.000Z",
    },
    {
      ...occurrence, appId: crypto.randomUUID(),
      eventId: "other-payload", messageId: "other-envelope", culprit: "other.ts",
      receivedAt: "2026-12-18T10:02:00.000Z",
    },
  ]);
  expect(await issueEventsDAO.latestEnvelope(appId, fingerprint)).toEqual({
    messageId: "new-envelope", projectId, culprit: "new.ts",
  });
});
