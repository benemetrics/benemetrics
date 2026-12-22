/**
 * Unit Test: the issue grouping protocol (pure).
 *
 * Covers the fingerprint, the title, the culprit, the level and the type
 * — the fields the issue projection stores. No database, no HTTP.
 */

import { describe, it, expect } from "bun:test";
import { issueFingerprint, issueDigest } from "../domain/issue-digest";
import type { SentryEvent } from "../protocol/sentry";

function errorEvent(overrides: SentryEvent = {}): SentryEvent {
  return {
    event_id: "e1",
    message: "boom",
    ...overrides,
  };
}

function frames(...list: Array<{ filename?: string; function?: string; lineno?: number; in_app?: boolean }>): SentryEvent["exception"] {
  return {
    values: [
      { type: "TypeError", value: "boom", stacktrace: { frames: list } },
    ],
  };
}

describe("Issue grouping", () => {
  it("keys an explicit fingerprint joined with ::, expanding {{ default }} and capping it at 500 characters", () => {
    expect(
      issueFingerprint({ fingerprint: ["database-error", "checkout"] }),
    ).toBe("database-error::checkout");
    const payload = errorEvent({
      fingerprint: ["database-error", "{{ default }}"],
    });
    expect(issueFingerprint(payload)).toBe(
      `database-error::${issueFingerprint({ ...payload, fingerprint: undefined })}`,
    );
    expect(issueFingerprint({ fingerprint: ["x".repeat(600)] }).length).toBe(500);
  });

  it("keys an exception by type, crash frame and function: the newest in_app frame with a filename, else the newest with one, else the last", () => {
    expect(
      issueFingerprint({
        exception: frames(
          { filename: "a.js", function: "first", in_app: false },
          { filename: "b.js", function: "boom", in_app: true },
        ),
      }),
    ).toBe("TypeError@b.js:boom");
    expect(
      issueFingerprint({
        exception: frames(
          { filename: "a.js", function: "a", in_app: true },
          { filename: "b.js", function: "b", in_app: false },
          { filename: "c.js", function: "c", in_app: true },
        ),
      }),
    ).toBe("TypeError@c.js:c");
    expect(
      issueFingerprint({
        exception: frames(
          { filename: "a.js", function: "a" },
          { filename: "b.js", function: "b" },
          { function: "no-file" },
        ),
      }),
    ).toBe("TypeError@b.js:b");
    expect(
      issueFingerprint({ exception: frames({ function: "only" }) }),
    ).toBe("TypeError@:only");
    expect(
      issueFingerprint({ exception: frames({ filename: "x".repeat(5000) }) }),
    ).toHaveLength(500);
  });

  it("keys a message event by its text, and an event with neither it nor an exception with frames as unknown", () => {
    expect(issueFingerprint({ message: "something broke" })).toBe(
      "msg:something broke",
    );
    expect(
      issueFingerprint({ exception: { values: [{ type: "Error" }] } }),
    ).toBe("unknown");
    expect(issueFingerprint({})).toBe("unknown");
  });

  it("titles an event by its first exception, else its message, else its fingerprint", () => {
    expect(issueDigest(errorEvent({ exception: frames() })).title).toBe(
      "TypeError: boom",
    );
    expect(issueDigest({ message: "plain failure" }).title).toBe(
      "plain failure",
    );
    expect(issueDigest({}).title).toBe("unknown");
  });

  it("takes the culprit from the event, else the crash frame's filename and line, else none", () => {
    const exception = frames({ filename: "a.js", lineno: 7, function: "boom" });
    expect(
      issueDigest(errorEvent({ culprit: "myFunction", exception })).culprit,
    ).toBe("myFunction");
    expect(issueDigest(errorEvent({ exception })).culprit).toBe("a.js:7");
    expect(issueDigest(errorEvent()).culprit).toBeNull();
  });

  it("normalizes the level to error by default, types an exception as error and a message as message, and carries the release", () => {
    expect(issueDigest(errorEvent({ level: "WARNING" })).level).toBe("warning");
    expect(issueDigest(errorEvent({ level: "fatal" })).level).toBe("fatal");
    expect(issueDigest(errorEvent()).level).toBe("error");
    expect(issueDigest(errorEvent({ level: "nonsense" })).level).toBe("error");
    expect(issueDigest(errorEvent({ exception: frames() })).type).toBe("error");
    expect(issueDigest(errorEvent()).type).toBe("message");
    expect(issueDigest(errorEvent({ release: "1.2.3" })).release).toBe("1.2.3");
    expect(issueDigest(errorEvent()).release).toBeNull();
  });
});
