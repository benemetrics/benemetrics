import { describe, expect, it } from "bun:test";
import { eventLevel, toEventView, type StoredEventRecord } from "../lib/event-view";

function record(items: Record<string, unknown> = {}): StoredEventRecord {
  return {
    id: "event-1",
    receivedAt: "2026-11-12T10:00:00.000Z",
    envelopeItems: JSON.stringify(
      Object.entries(items).map(([type, payload]) => ({ header: { type }, payload })),
    ),
  };
}

describe("backend event presentation", () => {
  it("maps an exception event and its replay reference", () => {
    const view = toEventView(
      record({
        event: {
          timestamp: 1_760_000_000,
          level: "error",
          release: "1.2.0",
          environment: "production",
          exception: {
            values: [{ type: "TypeError", value: "Cannot read x" }],
          },
          user: { email: "user@example.com" },
          tags: { browser: "Chrome" },
          contexts: {
            browser: { name: "Chrome", version: "131" },
            os: { name: "Linux" },
            replay: { replay_id: "replay-1" },
          },
        },
      }),
    );
    expect(view.title).toBe("TypeError: Cannot read x");
    expect(view.level).toBe("error");
    expect(view.release).toBe("1.2.0");
    expect(view.environment).toBe("production");
    expect(view.user).toBe("user@example.com");
    expect(view.browser).toBe("Chrome 131");
    expect(view.os).toBe("Linux");
    expect(view.hasReplay).toBe(true);
    expect(view.replayId).toBe("replay-1");
    expect(view.timestamp).toBe(new Date(1_760_000_000_000).toISOString());
  });

  it("maps a transaction event", () => {
    const view = toEventView(
      record({
        transaction: { transaction: "GET /api/cart", op: "http.server" },
      }),
    );
    expect(view.title).toBe("GET /api/cart (http.server)");
    expect(view.level).toBe("info");
    expect(view.hasReplay).toBe(false);
  });

  it("maps feedback and falls back to receivedAt", () => {
    const view = toEventView(record({ feedback: { message: "Broken" } }));
    expect(view.title).toBe("User feedback");
    expect(view.timestamp).toBe("2026-11-12T10:00:00.000Z");
    expect(view.release).toBe("");
    expect(view.environment).toBe("");
  });

  it("shows a replay segment as a session replay with its replay id", () => {
    const view = toEventView(
      record({
        replay_event: {
          replay_id: "replay-9",
          segment_id: 2,
          timestamp: 1_760_000_000,
          release: "1.2.0",
          environment: "production",
        },
        replay_recording: {},
      }),
    );
    expect(view.title).toBe("Session replay · segment 2");
    expect(view.level).toBe("info");
    expect(view.hasReplay).toBe(true);
    expect(view.replayId).toBe("replay-9");
    expect(view.release).toBe("1.2.0");
    expect(view.environment).toBe("production");
  });

  it("shows a session update by its status", () => {
    const view = toEventView(
      record({ session: { status: "crashed", timestamp: "2026-11-12T09:00:00.000Z", attrs: { release: "1.2.0", environment: "production" } } }),
    );
    expect(view.title).toBe("Session crashed");
    expect(view.level).toBe("info");
    expect(view.hasReplay).toBe(false);
    expect(view.release).toBe("1.2.0");
    expect(view.timestamp).toBe("2026-11-12T09:00:00.000Z");
  });

  it("treats debug levels as info", () => {
    const view = toEventView(record({ event: { level: "debug" } }));
    expect(view.level).toBe("info");
  });
});

describe("eventLevel", () => {
  it("reads debug as info and keeps the known levels", () => {
    expect(eventLevel({ level: "debug" }, false)).toBe("info");
    expect(eventLevel({ level: "warning" }, true)).toBe("warning");
  });

  it("falls back to info for a transaction and error otherwise", () => {
    expect(eventLevel({}, true)).toBe("info");
    expect(eventLevel({ level: "loud" }, false)).toBe("error");
    expect(eventLevel(null, false)).toBe("error");
  });
});
