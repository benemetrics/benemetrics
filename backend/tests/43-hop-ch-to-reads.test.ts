/**
 * Hop 4 — ClickHouse -> API reads.
 *
 * Rows are seeded directly (bypassing ingestion entirely); the events
 * API must serve them: list with project/app filters and pagination,
 * detail by id, and 404 for unknown ids.
 */

import { describe, it, expect } from "bun:test";
import { eventsDAO } from "clickhouse";
import {
  ADMIN_HEADERS,
  handleFetch as fetch,
  startTestApp,
  TEST_ORIGIN,
  waitForEventPayload,
} from "./test-helpers";
import type { StoredEventRecord } from "frontend/src/lib/event-view";
import { parseStoredEvent } from "e2e/stored-events";
async function seedEvent(
  app: { projectId: string; appId: string },
  eventId: string,
  message: string,
  receivedAt: string,
): Promise<void> {
  await eventsDAO.insert([
    {
      id: eventId,
      projectId: app.projectId,
      appId: app.appId,
      envelopeHeader: JSON.stringify({ event_id: eventId }),
      envelopeItems: JSON.stringify([
        {
          header: { type: "event", length: 0 },
          payload: { event_id: eventId, level: "error", message },
        },
      ]),
      release: "",
      receivedAt,
    },
  ]);
}

interface ListBody {
  data: StoredEventRecord[];
}

describe("Hop 4: ClickHouse -> reads", () => {
  it("pages past the exact occurrence when event IDs repeat", async () => {
    const app = await startTestApp();
    const now = Date.now();
    const repeated = crypto.randomUUID();
    const middle = crypto.randomUUID();
    await seedEvent(app, repeated, "old retry", new Date(now - 3000).toISOString());
    await seedEvent(app, middle, "middle", new Date(now - 2000).toISOString());
    await seedEvent(app, repeated, "new retry", new Date(now - 1000).toISOString());
    const first = await (await fetch(`${TEST_ORIGIN}/api/apps/${app.appId}/events?limit=1`, { headers: ADMIN_HEADERS })).json() as ListBody;
    expect(first.data[0]?.id).toBe(repeated);
    const cursor = new URLSearchParams({ limit: "1", cursor: repeated, before: first.data[0]!.receivedAt });
    const next = await (await fetch(`${TEST_ORIGIN}/api/apps/${app.appId}/events?${cursor}`, { headers: ADMIN_HEADERS })).json() as ListBody;
    expect(next.data[0]?.id).toBe(middle);
    expect((await fetch(`${TEST_ORIGIN}/api/apps/${app.appId}/events?cursor=x&before=invalid`, { headers: ADMIN_HEADERS })).status).toBe(400);
    expect((await fetch(`${TEST_ORIGIN}/api/apps/${app.appId}/events?cursor=x`, { headers: ADMIN_HEADERS })).status).toBe(400);
  });
  it("serves directly seeded rows in the list, by id, and 404s unknowns", async () => {
    const app = await startTestApp();
    const secondApp = (await (
      await fetch(`${TEST_ORIGIN}/api/projects/${app.projectId}/apps`, {
        method: "POST",
        headers: ADMIN_HEADERS,
        body: JSON.stringify({
          name: "Hop 4 Second App",
          platform: "frontend",
        }),
      })
    ).json()) as { id: string };

    const now = Date.now();
    const oldest = crypto.randomUUID();
    const newest = crypto.randomUUID();
    const latest = crypto.randomUUID();
    const other = crypto.randomUUID();
    await seedEvent(
      app,
      oldest,
      "seeded oldest",
      new Date(now - 120_000).toISOString(),
    );
    await seedEvent(
      app,
      newest,
      "seeded newest",
      new Date(now - 60_000).toISOString(),
    );
    await seedEvent(
      app,
      latest,
      "seeded latest",
      new Date(now - 10_000).toISOString(),
    );
    await seedEvent(
      { projectId: app.projectId, appId: secondApp.id },
      other,
      "seeded other app",
      new Date(now - 30_000).toISOString(),
    );

    const list = (await (
      await fetch(`${TEST_ORIGIN}/api/apps/${app.appId}/events?limit=10`, {
        headers: ADMIN_HEADERS,
      })
    ).json()) as ListBody;
    expect(list.data).toHaveLength(3);
    // Newest first, and only this app's events.
    expect(list.data.map((item) => item.id)).toEqual([latest, newest, oldest]);
    const newestItem = parseStoredEvent(
      list.data.find((item) => item.id === newest)!,
    );
    expect(newestItem.event?.message).toBe("seeded newest");
    expect(newestItem.itemTypes).toEqual(["event"]);

    const otherList = (await (
      await fetch(`${TEST_ORIGIN}/api/apps/${secondApp.id}/events?limit=10`, {
        headers: ADMIN_HEADERS,
      })
    ).json()) as ListBody;
    expect(otherList.data.map((item) => item.id)).toEqual([other]);

    // A `since` bounds the window in time: the event older than the cutoff
    // drops out, the rest stay.
    const since = (await (
      await fetch(
        `${TEST_ORIGIN}/api/apps/${app.appId}/events?limit=10&since=${encodeURIComponent(new Date(now - 90_000).toISOString())}`,
        { headers: ADMIN_HEADERS },
      )
    ).json()) as ListBody;
    expect(since.data).toHaveLength(2);
    expect(since.data.map((item) => item.id)).toEqual([latest, newest]);

    // An `until` closes the window: only the event before it stays.
    const until = (await (
      await fetch(
        `${TEST_ORIGIN}/api/apps/${app.appId}/events?limit=10&until=${encodeURIComponent(new Date(now - 90_000).toISOString())}`,
        { headers: ADMIN_HEADERS },
      )
    ).json()) as ListBody;
    expect(until.data.map((item) => item.id)).toEqual([oldest]);

    const paged = (await (
      await fetch(`${TEST_ORIGIN}/api/apps/${app.appId}/events?limit=2`, {
        headers: ADMIN_HEADERS,
      })
    ).json()) as ListBody;
    expect(paged.data).toHaveLength(2);

    const cursor = paged.data[paged.data.length - 1]!.id;
    const nextPage = (await (
      await fetch(
        `${TEST_ORIGIN}/api/apps/${app.appId}/events?limit=2&cursor=${encodeURIComponent(cursor)}&before=${encodeURIComponent(paged.data.at(-1)!.receivedAt)}`,
        { headers: ADMIN_HEADERS },
      )
    ).json()) as ListBody;
    expect(nextPage.data).toHaveLength(1);
    expect(nextPage.data[0]!.id).not.toBe(cursor);

    const detail = await waitForEventPayload(app.appId, newest);
    // The detail route returns the event payload itself.
    expect(detail.event_id).toBe(newest);
    expect(detail.message).toBe("seeded newest");

    const missing = await fetch(
      `${TEST_ORIGIN}/api/apps/${app.appId}/events/${crypto.randomUUID()}`,
      {
        headers: ADMIN_HEADERS,
      },
    );
    expect(missing.status).toBe(404);
  });

  it("filters the list by the level the Events tab shows", async () => {
    const app = await startTestApp();
    const now = Date.now();
    // Each item list maps to the level the frontend derives for it.
    const cases: Array<[string, unknown[]]> = [
      [
        "warning",
        [{ header: { type: "event" }, payload: { level: "warning" } }],
      ],
      ["info", [{ header: { type: "event" }, payload: { level: "debug" } }]],
      ["error", [{ header: { type: "event" }, payload: {} }]],
      ["info", [{ header: { type: "transaction" }, payload: {} }]],
      ["error", [{ header: { type: "feedback" }, payload: {} }]],
      [
        "fatal",
        [
          { header: { type: "transaction" }, payload: { level: "info" } },
          { header: { type: "event" }, payload: { level: "fatal" } },
        ],
      ],
    ];
    const ids = cases.map(() => crypto.randomUUID());
    await eventsDAO.insert(
      cases.map(([, items], index) => ({
        id: ids[index]!,
        projectId: app.projectId,
        appId: app.appId,
        envelopeHeader: "{}",
        envelopeItems: JSON.stringify(items),
        release: "",
        receivedAt: new Date(now - index * 1000).toISOString(),
      })),
    );

    const idsAt = async (level: string) =>
      (
        (await (
          await fetch(
            `${TEST_ORIGIN}/api/apps/${app.appId}/events?limit=10&level=${level}`,
            { headers: ADMIN_HEADERS },
          )
        ).json()) as ListBody
      ).data.map((item) => item.id);
    for (const level of ["fatal", "error", "warning", "info"]) {
      expect(await idsAt(level)).toEqual(
        ids.filter((_, index) => cases[index]![0] === level),
      );
    }
    expect(
      (
        await fetch(`${TEST_ORIGIN}/api/apps/${app.appId}/events?level=debug`, {
          headers: ADMIN_HEADERS,
        })
      ).status,
    ).toBe(400);
  });

  it("leaves replay segments out of the list, since each belongs to another event", async () => {
    const app = await startTestApp();
    const now = Date.now();
    const [eventId, replayId] = [crypto.randomUUID(), crypto.randomUUID()];
    await eventsDAO.insert(
      [
        [eventId, [{ header: { type: "event" }, payload: { level: "error" } }]],
        [
          replayId,
          [
            { header: { type: "replay_event" }, payload: { replay_id: "rp1" } },
            { header: { type: "replay_recording" }, payload: { key: "k" } },
          ],
        ],
      ].map(([id, items], index) => ({
        id: id as string,
        projectId: app.projectId,
        appId: app.appId,
        envelopeHeader: "{}",
        envelopeItems: JSON.stringify(items),
        release: "",
        receivedAt: new Date(now - index * 1000).toISOString(),
      })),
    );

    const list = (await (
      await fetch(`${TEST_ORIGIN}/api/apps/${app.appId}/events?limit=10`, {
        headers: ADMIN_HEADERS,
      })
    ).json()) as ListBody;
    expect(list.data.map((item) => item.id)).toEqual([eventId]);
    expect(
      (
        await fetch(`${TEST_ORIGIN}/api/apps/${app.appId}/events/${replayId}`, {
          headers: ADMIN_HEADERS,
        })
      ).status,
    ).toBe(200);
  });
});
