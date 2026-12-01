/**
 * DAO internals that are hard to reach through the HTTP surface:
 *   - pg-errors unique-violation extraction (message-only, cause chains)
 *   - app key rotation mints a fresh database-side key
 *   - channel-id scoping, issue last_seen, rule trigger time, token upsert
 *   - the flag ↔ segment join table
 *   - source-map symbolication lookup
 */

import { describe, it, expect } from "bun:test";
import { uniqueViolationConstraint } from "db/pg-errors";
import { appDAO } from "db/dao/apps";
import { projectDAO } from "db/dao/projects";
import { alertRuleDAO } from "db/dao/alerts/rules";
import { alertChannelDAO } from "db/dao/alerts/channels";
import { issueDAO } from "db/dao/issues";
import { featureFlagDAO } from "db/dao/feature-flags";
import { segmentDAO } from "db/dao/feature-flags/segments";
import { sourceMapDAO } from "db/dao/source-maps";
import { sourceMapTokenDAO } from "db/dao/source-maps/tokens";

import { uniq } from "./test-helpers";

async function makeProject() {
  return projectDAO.create({ name: `DaoEdges-${uniq()}` });
}

async function makeApp(projectId: string) {
  return appDAO.create({
    projectId,
    name: `App-${uniq()}`,
    platform: "javascript",
  });
}

describe("uniqueViolationConstraint", () => {
  it("reads the constraint from the code + constraint fields", () => {
    expect(
      uniqueViolationConstraint(
        Object.assign(new Error("duplicate"), {
          code: "23505",
          constraint: "users_email_key",
        }),
      ),
    ).toBe("users_email_key");
    expect(
      uniqueViolationConstraint(
        Object.assign(new Error("duplicate"), {
          code: 23505,
          constraint: "numeric_code",
        }),
      ),
    ).toBe("numeric_code");
  });

  it("falls back to the PostgreSQL message", () => {
    expect(
      uniqueViolationConstraint(
        Object.assign(
          new Error(
            'duplicate key value violates unique constraint "releases_app_id_version_index"',
          ),
          { code: "23505" },
        ),
      ),
    ).toBe("releases_app_id_version_index");
  });

  it("walks the cause chain", () => {
    const inner = Object.assign(new Error("duplicate"), {
      code: "23505",
      constraint: "nested_constraint",
    });
    const outer = Object.assign(new Error("wrapped"), { cause: inner });
    expect(uniqueViolationConstraint(outer)).toBe("nested_constraint");
  });

  it("returns undefined for non-objects, other codes and missing constraints", () => {
    expect(uniqueViolationConstraint("not an error")).toBeUndefined();
    expect(uniqueViolationConstraint(null)).toBeUndefined();
    expect(
      uniqueViolationConstraint(
        Object.assign(new Error("foreign key"), {
          code: "23503",
          constraint: "fk",
        }),
      ),
    ).toBeUndefined();
    expect(
      uniqueViolationConstraint(
        Object.assign(new Error("duplicate with no constraint"), {
          code: "23505",
        }),
      ),
    ).toBeUndefined();
    // A non-string message cannot be scanned; the constraint stays unknown.
    expect(
      uniqueViolationConstraint({ code: "23505", message: 42 }),
    ).toBeUndefined();
  });

  it("stops after ten cause levels", () => {
    const inner = Object.assign(new Error("duplicate"), {
      code: "23505",
      constraint: "too_deep",
    });
    let outer: { cause?: unknown } = inner;
    for (let depth = 0; depth < 10; depth += 1) outer = { cause: outer };
    expect(uniqueViolationConstraint(outer)).toBeUndefined();
  });
});

describe("rotatePublicKey", () => {
  it("mints a fresh database-side key", async () => {
    const project = await makeProject();
    const target = await makeApp(project.id);
    const other = await makeApp(project.id);

    const rotated = await appDAO.rotatePublicKey(target.id);
    if (!rotated) throw new Error("Expected a rotated key");
    expect(rotated.publicKey).not.toBe(target.publicKey);
    expect(rotated.previousPublicKey).toBe(target.publicKey);
    expect(rotated.publicKey).not.toBe(other.publicKey);
    expect(rotated.publicKey).toMatch(/^[0-9a-f]{32}$/);
    const lookup = await appDAO.findByPublicKey(rotated.publicKey);
    expect(lookup?.id).toBe(target.id);
  });

  it("gives each concurrent rotation the key it replaced", async () => {
    const project = await makeProject();
    const target = await makeApp(project.id);

    const [a, b] = await Promise.all([
      appDAO.rotatePublicKey(target.id),
      appDAO.rotatePublicKey(target.id),
    ]);
    if (!a || !b) throw new Error("Expected rotated keys");
    // The two rotations chain: one retired the original key, the other the
    // key the first one minted.
    const keys = new Set([a.previousPublicKey, b.previousPublicKey]);
    expect(keys.has(target.publicKey)).toBe(true);
    expect(keys.has(a.publicKey) || keys.has(b.publicKey)).toBe(true);
  });

  it("returns undefined for an unknown app", async () => {
    expect(await appDAO.rotatePublicKey(crypto.randomUUID())).toBeUndefined();
  });
});

describe("DAO scoping and bookkeeping", () => {
  it("checks only the requested channel ids in the project", async () => {
    const project = await makeProject();
    const other = await makeProject();
    const mine = (await alertChannelDAO.create({
      name: `channel-${uniq()}`,
      type: "webhook",
      config: {},
      projectId: project.id,
    }))!;
    const foreign = (await alertChannelDAO.create({
      name: `channel-${uniq()}`,
      type: "webhook",
      config: {},
      projectId: other.id,
    }))!;

    const found = await alertChannelDAO.findExistingIds(project.id, [
      mine.id,
      foreign.id,
    ]);
    expect(found.map((row) => row.id)).toEqual([mine.id]);
  });

  it("advances last_seen when an issue repeats", async () => {
    const project = await makeProject();
    const app = await makeApp(project.id);
    const now = new Date().toISOString();
    const later = new Date(Date.now() + 1000).toISOString();
    const fingerprint = `fp-${uniq()}`;
    const created = await issueDAO.insert({
      appId: app.id,
      fingerprint,
      firstRelease: "1.0.0",
      receivedAt: now,
    });

    await issueDAO.insert({
      appId: app.id,
      fingerprint,
      firstRelease: "1.0.0",
      receivedAt: later,
    });

    const stored = await issueDAO.findById(created!.id, app.id);
    expect(stored!.lastSeen).toBe(later);
  });

  it("keeps the first release of the issue's first event", async () => {
    const project = await makeProject();
    const app = await makeApp(project.id);
    const fingerprint = `fp-${uniq()}`;
    for (const firstRelease of [null, "2.0.0"]) {
      await issueDAO.insert({
        appId: app.id,
        fingerprint,
        firstRelease,
        receivedAt: new Date().toISOString(),
      });
    }

    // Past Postgres's 65,535 bind parameters: the lookup still answers.
    const fingerprints = Array.from({ length: 70_000 }, (_, i) => `x-${i}`);
    fingerprints.push(fingerprint);
    const [found] = await issueDAO.findByIdentity(app.id, fingerprints);
    expect(found?.fingerprint).toBe(fingerprint);
    expect(found?.firstRelease).toBeNull();
  });

  it("records the last trigger time for the UI", async () => {
    const project = await makeProject();
    const app = await makeApp(project.id);
    const rule = await alertRuleDAO.create(
      {
        name: `trigger-${uniq()}`,
        trigger: "threshold",
        metric: "event_count",
        operator: "gt",
        threshold: 1,
        windowSeconds: 60,
        appId: app.id,
      },
      [],
    );

    const firedAt = new Date().toISOString();
    await alertRuleDAO.recordTriggered(rule.id, firedAt);
    expect((await alertRuleDAO.findById(rule.id))?.lastTriggeredAt).toBe(
      firedAt,
    );
  });

  it("rotates an app token with one upsert instead of create-on-conflict", async () => {
    const project = await makeProject();
    const app = await makeApp(project.id);

    const first = await sourceMapTokenDAO.rotateForApp(app.id, "admin");
    const second = await sourceMapTokenDAO.rotateForApp(app.id, "admin");

    expect(second.id).toBe(first.id);
    expect(second.token).not.toBe(first.token);
  });
});

describe("flag segments join table", () => {
  it("preserves the order the caller supplied", async () => {
    const project = await makeProject();
    const first = await segmentDAO.create({
      projectId: project.id,
      name: `seg-a-${uniq()}`,
      description: "",
      rules: [],
    });
    const second = await segmentDAO.create({
      projectId: project.id,
      name: `seg-b-${uniq()}`,
      description: "",
      rules: [],
    });

    const flag = await featureFlagDAO.create({
      projectId: project.id,
      key: `ordered-${uniq()}`,
      type: "boolean",
      segments: [second.id, first.id],
    });

    expect(flag.segments).toEqual([second.id, first.id]);
  });

  it("detaches a deleted segment and leaves no audience", async () => {
    const project = await makeProject();
    const only = await segmentDAO.create({
      projectId: project.id,
      name: `only-${uniq()}`,
      description: "",
      rules: [],
    });

    const flag = await featureFlagDAO.create({
      projectId: project.id,
      key: `detach-${uniq()}`,
      type: "boolean",
      segments: [only.id],
    });
    expect(flag.segments).toEqual([only.id]);

    await segmentDAO.delete(only.id, [project.id]);
    const after = await featureFlagDAO.findById(flag.id);
    expect(after!.segments).toEqual([]);
  });

  it("bumps linked flags only when the audience changes", async () => {
    const project = await makeProject();
    const segment = await segmentDAO.create({
      projectId: project.id,
      name: `touch-${uniq()}`,
      rules: [],
    });
    const flag = await featureFlagDAO.create({
      projectId: project.id,
      key: `touch-${uniq()}`,
      type: "boolean",
      segments: [segment.id],
    });

    await segmentDAO.update(segment.id, { name: "renamed", description: "d" });
    expect((await featureFlagDAO.findById(flag.id))!.updatedAt).toBe(
      flag.updatedAt,
    );

    await segmentDAO.update(segment.id, { match: "any" });
    expect((await featureFlagDAO.findById(flag.id))!.updatedAt).not.toBe(
      flag.updatedAt,
    );
  });
});

describe("source-map symbolication lookup", () => {
  it("returns the artifacts for an app + release", async () => {
    const project = await makeProject();
    const app = await makeApp(project.id);

    await sourceMapDAO.create({
      appId: app.id,
      release: "3.0.0",
      dist: null,
      filename: "app.js.map",
      mapJson: "{}",
    });

    const rows = await sourceMapDAO.find(app.id, "3.0.0", []);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.filename).toBe("app.js.map");
    expect(await sourceMapDAO.findBody(rows[0]!.id)).toBe("{}");
  });
});
