import { describe, it, expect } from "bun:test";
import { eventsDAO, issueEventsDAO, metricsDAO } from "clickhouse";
import { chQuery } from "clickhouse/client";
import { raw } from "clickhouse/params";
import { events, issueEvents } from "clickhouse/schema/events";
import { metrics } from "clickhouse/schema/metrics";
import { replayObjectPrefix } from "../domain/replays";
import { objectStore } from "../object-store";
import {
  ADMIN_HEADERS,
  handleFetch,
  startTestApp,
  TEST_ORIGIN,
  waitFor,
} from "./test-helpers";

async function seed(app: { projectId: string; appId: string }) {
  const receivedAt = new Date().toISOString();
  const id = crypto.randomUUID();
  await eventsDAO.insert([
    {
      id,
      projectId: app.projectId,
      appId: app.appId,
      envelopeHeader: "{}",
      envelopeItems: "[]",
      release: "",
      receivedAt,
    },
  ]);
  await metricsDAO.insert([
    {
      projectId: app.projectId,
      appId: app.appId,
      eventId: id,
      metric: "duration",
      value: 1,
      dimension: "GET /",
      tags: {},
      receivedAt,
    },
  ]);
  await issueEventsDAO.insert([
    {
      appId: app.appId,
      projectId: app.projectId,
      eventId: id,
      messageId: id,
      fingerprint: "fp",
      title: "Error",
      culprit: "",
      type: "error",
      level: "error",
      release: "",
      environment: "",
      user: "",
      replayId: "",
      tags: {},
      receivedAt,
    },
  ]);
  const key = `${replayObjectPrefix(app.projectId, app.appId, "r1")}segment.json`;
  await objectStore().write(key, "[]");
  return key;
}

async function stored(app: { projectId: string; appId: string }, key: string) {
  const counts = await Promise.all(
    [events, metrics, issueEvents].map(async (table) => {
      const [row] = await chQuery<{ c: string }>(
        raw(
          `SELECT count() AS c FROM ${table.qualifiedName}
            WHERE projectId = {projectId:String} AND appId = {appId:String}`,
          { projectId: app.projectId, appId: app.appId },
        ),
      );
      return Number(row?.c);
    }),
  );
  return { counts, replay: await objectStore().exists(key) };
}

const deleteApp = (app: { projectId: string; appId: string }, query = "") =>
  handleFetch(
    `${TEST_ORIGIN}/api/projects/${app.projectId}/apps/${app.appId}${query}`,
    { method: "DELETE", headers: ADMIN_HEADERS },
  );

describe("App delete", () => {
  it("keeps the stored data without purge", async () => {
    const app = await startTestApp();
    const key = await seed(app);
    expect((await deleteApp(app)).status).toBe(200);
    expect(await stored(app, key)).toEqual({ counts: [1, 1, 1], replay: true });
    await objectStore().delete(key);
  });

  it("deletes the stored data after the purge delay with purge=true", async () => {
    const app = await startTestApp();
    const key = await seed(app);
    // The route reads the delay as it queues the purge.
    process.env.APP_PURGE_DELAY_MS = "1500";
    try {
      expect((await deleteApp(app, "?purge=true")).status).toBe(200);
      expect(
        (
          await handleFetch(`${TEST_ORIGIN}/api/apps/${app.appId}`, {
            headers: ADMIN_HEADERS,
          })
        ).status,
      ).toBe(404);
      expect(await stored(app, key)).toEqual({
        counts: [1, 1, 1],
        replay: true,
      });
      expect(
        await waitFor(
          () => stored(app, key),
          (state) => !state.replay && state.counts.every((c) => c === 0),
        ),
      ).toEqual({ counts: [0, 0, 0], replay: false });
    } finally {
      delete process.env.APP_PURGE_DELAY_MS;
    }
  });

  it("purges a project deleted with purge=true", async () => {
    const app = await startTestApp();
    const key = await seed(app);
    process.env.APP_PURGE_DELAY_MS = "500";
    try {
      expect(
        (
          await handleFetch(
            `${TEST_ORIGIN}/api/projects/${app.projectId}?purge=true`,
            { method: "DELETE", headers: ADMIN_HEADERS },
          )
        ).status,
      ).toBe(200);
      expect(
        await waitFor(
          () => stored(app, key),
          (state) => !state.replay && state.counts.every((c) => c === 0),
        ),
      ).toEqual({ counts: [0, 0, 0], replay: false });
    } finally {
      delete process.env.APP_PURGE_DELAY_MS;
    }
  });
});
