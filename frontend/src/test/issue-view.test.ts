import { describe, expect, it } from "bun:test";
import { occurrencesToEvents, toIssueView, type BackendIssue } from "../lib/issue-view";

const record: BackendIssue = {
  id: "2f1c7d1e-0000-7000-8000-000000000001",
  appId: "2f1c7d1e-0000-7000-8000-000000000002",
  fingerprint: "abcdef0123456789",
  title: "TypeError: Cannot read properties of undefined",
  culprit: "CartSummary.computeTotal",
  level: "error",
  type: "error",
  firstRelease: "1.0.0",
  lastRelease: "1.2.0",
  status: "unresolved",
  resolvedAt: null,
  eventCount: 42,
  userCount: 17,
  tags: JSON.stringify({
    environment: "staging",
    browser: "Firefox 132",
    os: "macOS",
    device: "desktop",
    flag: "on",
    handled: "no",
    assignee: "marta",
  }),
  firstSeen: "2026-11-01T10:00:00.000Z",
  lastSeen: "2026-11-12T09:00:00.000Z",
  latestEventId: "event-1",
};

describe("backend issue presentation", () => {
  it("maps identity, status and counts from the backend row", () => {
    const view = toIssueView(record);
    expect(view.id).toBe(record.id);
    expect(view.shortId).toBe("ABCDEF01");
    expect(view.type).toBe("TypeError");
    expect(view.message).toBe("Cannot read properties of undefined");
    expect(view.culprit).toBe("CartSummary.computeTotal");
    expect(view.level).toBe("error");
    expect(view.status).toBe("unresolved");
    expect(view.events).toBe(42);
    expect(view.users).toBe(17);
    expect(view.tags.environment).toBe("staging");
    expect(view.tags.browser).toBe("Firefox 132");
    expect(view.tags.release).toBe("1.2.0");
    expect(view.assignee).toBe("marta");
    expect(view.firstSeen).toBe(record.firstSeen);
    expect(view.lastSeen).toBe(record.lastSeen);
    expect(view.firstSeenRelease).toBe("1.0.0");
  });

  it("lets a status override win", () => {
    expect(toIssueView(record, "resolved").status).toBe("resolved");
  });

  it("maps unknown backend levels to error", () => {
    expect(toIssueView({ ...record, level: "debug" }).level).toBe("error");
    expect(toIssueView({ ...record, level: "fatal" }).level).toBe("fatal");
  });

  it("ignores malformed tag JSON", () => {
    const view = toIssueView({ ...record, tags: "not json" });
    expect(view.tags.browser).toBe("");
    expect(view.assignee).toBeUndefined();
  });
});

describe("issue occurrences", () => {
  const row = {
    eventId: "e1",
    messageId: "m1",
    receivedAt: "2026-11-12T09:00:00.000Z",
    title: "TypeError: boom",
    level: "error",
    release: "1.2.0",
    environment: "production",
    user: "ada",
  };

  it("carries the replay of an occurrence that has one", () => {
    const [withReplay, without] = occurrencesToEvents("i1", [
      { ...row, replayId: "rp1" },
      { ...row, eventId: "e2", replayId: "" },
    ]);
    expect(withReplay).toMatchObject({ hasReplay: true, replayId: "rp1" });
    expect(without).toMatchObject({ hasReplay: false });
    expect(without!.replayId).toBeUndefined();
  });
});
