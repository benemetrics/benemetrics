import { describe, expect, it, spyOn, mock } from "bun:test";
import {
  featureFlagDAO,
  FlagInputError,
  type FeatureFlagRow,
} from "db/dao/feature-flags";
import { segmentDAO } from "db/dao/feature-flags/segments";
import { scopeDAO } from "db/dao/permissions/scope";
import { nats, TOPICS } from "../nats";
import { resolveSegments } from "../domain/flag-validation";
import { expectHttpErrorAsync } from "./assert-http";
import { call, signIn } from "./helpers";

const projectId = "0190f5a0-0000-7000-8000-000000000001";
const flagId = "0190f5a0-0000-7000-8000-00000000000f";
const segmentId = "0190f5a0-0000-7000-8000-00000000000b";
const flagsPath = `/api/projects/${projectId}/feature-flags`;
const flagPath = `${flagsPath}/${flagId}`;
const segmentsPath = `${flagsPath}/segments`;
const segmentPath = `${segmentsPath}/${segmentId}`;
const segment = {
  id: segmentId,
  projectId,
  name: "pro",
  description: "",
  match: "all" as const,
  rules: [],
  updatedAt: "2026-12-09T00:00:00.000Z",
};
const flag: FeatureFlagRow = {
  id: flagId,
  projectId,
  key: "checkout",
  description: "",
  type: "boolean",
  value: "false",
  status: "draft",
  primaryMetric: "conversion",
  measurementVersion: "",
  updatedAt: "2026-12-09T00:00:00.000Z",
  segments: [],
  variants: [],
};
const arms = [
  { key: "control", name: "Control", value: false, weight: 50 },
  { key: "treatment", name: "Treatment", value: true, weight: 50 },
];
const rule = { attribute: "user.plan", operator: "equals", value: "pro" };

// A change tells the project's SDKs the ETag its new config serves.
const changed = `${TOPICS.FLAGS_CHANGED}.${projectId}`;
const etag = '"v2"';

/** A signed-in writer of the project, whose flag changes are published. */
function writer() {
  signIn();
  spyOn(scopeDAO, "check").mockResolvedValue({ writable: true });
  spyOn(featureFlagDAO, "servingConfig").mockResolvedValue({
    flags: [],
    segments: [segment],
    etag,
  });
  return spyOn(nats, "publish").mockReturnValue(undefined as never);
}

describe("flag create", () => {
  it("answers 400, telling no one, when a segment is outside the project", async () => {
    const publish = writer();
    spyOn(featureFlagDAO, "create").mockRejectedValue(
      new FlagInputError(`Segment ${segmentId} does not belong to this project`),
    );

    const response = await call("POST", flagsPath, {
      key: "x",
      type: "boolean",
      value: false,
      segments: [segmentId],
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: `Segment ${segmentId} does not belong to this project`,
    });
    expect(publish).not.toHaveBeenCalled();
  });

  it("stores a flag with its value as text, no arms when omitted, and tells the evaluators", async () => {
    const publish = writer();
    const create = spyOn(featureFlagDAO, "create").mockResolvedValue(flag);

    const response = await call("POST", flagsPath, {
      key: "checkout",
      type: "number",
      value: 42,
      segments: [segmentId],
      primaryMetric: "signup",
    });
    expect(response.status).toBe(200);
    expect(create).toHaveBeenCalledWith({
      key: "checkout",
      type: "number",
      value: "42",
      variants: [],
      segments: [segmentId],
      primaryMetric: "signup",
      projectId,
    });
    expect(publish).toHaveBeenCalledWith(changed, etag);
  });

  it("answers 404, telling no one, once the project is gone", async () => {
    const publish = writer();
    spyOn(featureFlagDAO, "create").mockResolvedValue(undefined);

    expect(
      (
        await call("POST", flagsPath, {
          key: "late",
          type: "boolean",
          value: false,
        })
      ).status,
    ).toBe(404);
    expect(publish).not.toHaveBeenCalled();
  });

  it("keeps 1-decimal weights and refuses an invalid flag (400) before storing it", async () => {
    {
      writer();
      const create = spyOn(featureFlagDAO, "create").mockResolvedValue(flag);
      const variants = [
        { ...arms[0]!, weight: 12.5 },
        { ...arms[1]!, weight: 0.4 },
      ];

      expect(
        (
          await call("POST", flagsPath, {
            key: "decimal",
            type: "boolean",
            value: false,
            variants,
          })
        ).status,
      ).toBe(200);
      expect(create.mock.calls[0]![0].variants).toEqual(variants);
    }
    {
      mock.clearAllMocks();
      writer();
      const create = spyOn(featureFlagDAO, "create");
      const valid = { key: "k", type: "boolean", value: false };
      const only = (weight: number) => [{ ...arms[1]!, key: "only", weight }];

      for (const body of [
        {},
        ...["", "has space", "a/b"].map((key) => ({ ...valid, key })),
        { ...valid, value: "yes" },
        { ...valid, type: "json", value: "{not json" },
        { ...valid, variants: arms.map((arm) => ({ ...arm, key: "dup" })) },
        { ...valid, variants: arms.map((arm) => ({ ...arm, weight: 60 })) },
        ...[12.55, Number.NaN, Number.POSITIVE_INFINITY, 101].map((weight) => ({
          ...valid,
          variants: only(weight),
        })),
        { ...valid, variants: [{ ...arms[0]!, key: "Default" }] },
        { ...valid, rolloutPercentage: 25 },
        { ...valid, name: "Nope" },
        { ...valid, targetingRules: [rule] },
        { ...valid, segments: Array.from({ length: 201 }, () => segmentId) },
      ])
        expect((await call("POST", flagsPath, body)).status).toBe(400);
      expect(create).not.toHaveBeenCalled();
    }
  });

  it("answers 401 without a user", async () => {
    const create = spyOn(featureFlagDAO, "create");
    expect(
      (
        await call("POST", flagsPath, {
          key: "k",
          type: "boolean",
          value: false,
        })
      ).status,
    ).toBe(401);
    expect(create).not.toHaveBeenCalled();
  });
});

describe("flag list", () => {
  it("passes the page and filters to the DAO, refusing an unknown status (400), and the declared fields, with the value as text, to one statement", async () => {
    {
      writer();
      const list = spyOn(featureFlagDAO, "list").mockResolvedValue([flag]);

      const response = await call(
        "GET",
        `${flagsPath}?limit=2&status=active&type=string&search=CHECK&cursor=${flagId}`,
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual([flag]);
      expect(list).toHaveBeenCalledWith({
        projectId,
        limit: 2,
        status: "active",
        type: "string",
        search: "CHECK",
        cursor: flagId,
      });

      expect((await call("GET", `${flagsPath}?status=bogus`)).status).toBe(400);
      expect(list).toHaveBeenCalledTimes(1);
    }
    {
      mock.clearAllMocks();
      const publish = writer();
      const patched = {
        ...flag,
        description: "Patched",
        value: "true",
        segments: [segmentId],
        primaryMetric: "signup",
      };
      const update = spyOn(featureFlagDAO, "update").mockResolvedValue(patched);

      const response = await call("PATCH", flagPath, {
        type: "boolean",
        description: "Patched",
        value: true,
        variants: [],
        segments: [segmentId],
        primaryMetric: "signup",
        // Undeclared: the key and internal columns are not editable.
        id: crypto.randomUUID(),
        key: "renamed",
        updatedAt: "1970-01-01T00:00:00.000Z",
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(patched);
      expect(update).toHaveBeenCalledWith(flagId, projectId, {
        type: "boolean",
        description: "Patched",
        value: "true",
        variants: [],
        segments: [segmentId],
        primaryMetric: "signup",
      });
      expect(publish).toHaveBeenCalledWith(changed, etag);
    }
  });
});

describe("flag patch", () => {

  it("checks the value and arms against the type sent, answers the statement's refusal with 400 and a missing or foreign flag with 404, telling no one", async () => {
    {
      writer();
      const update = spyOn(featureFlagDAO, "update");
      for (const body of [
        { description: "no type" },
        { type: "boolean", value: "yes" },
        { type: "string", value: true },
        { type: "boolean", variants: arms.map((arm) => ({ ...arm, weight: 60 })) },
        { type: "string", variants: arms },
        { type: "boolean", name: "Nope" },
        { type: "boolean", targetingRules: [rule] },
        { type: "boolean", rolloutPercentage: 25 },
        { type: "boolean", segments: Array.from({ length: 201 }, () => segmentId) },
      ])
        expect((await call("PATCH", flagPath, body)).status).toBe(400);
      expect(update).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      const publish = writer();
      spyOn(featureFlagDAO, "update").mockRejectedValue(
        new FlagInputError("This flag's type is string"),
      );

      const response = await call("PATCH", flagPath, {
        type: "boolean",
        value: true,
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: "This flag's type is string",
      });
      expect(publish).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      const publish = writer();
      // The statement is scoped to the project.
      const update = spyOn(featureFlagDAO, "update").mockResolvedValue(
        undefined,
      );

      expect(
        (await call("PATCH", flagPath, { type: "boolean", description: "x" }))
          .status,
      ).toBe(404);
      expect(update).toHaveBeenCalledWith(flagId, projectId, {
        type: "boolean",
        description: "x",
      });
      expect(publish).not.toHaveBeenCalled();
    }
  });
});

describe("flag status", () => {
  it("moves a flag between statuses, never out of archived (400), and deletes a draft, answering a gone or foreign flag with 200 and refusing a served one (400)", async () => {
    {
      const publish = writer();
      const setStatus = spyOn(featureFlagDAO, "setStatus").mockResolvedValue({
        flag: { ...flag, status: "paused" },
      });

      const paused = await call("POST", `${flagPath}/status`, {
        status: "paused",
      });
      expect(paused.status).toBe(200);
      expect(await paused.json()).toMatchObject({ status: "paused" });
      expect(setStatus).toHaveBeenCalledWith(flagId, projectId, "paused");
      expect(publish).toHaveBeenCalledWith(changed, etag);

      publish.mockClear();
      // Archived: the statement changed nothing.
      setStatus.mockResolvedValue({ flag: null });
      expect(
        (await call("POST", `${flagPath}/status`, { status: "active" })).status,
      ).toBe(400);
      setStatus.mockResolvedValue(undefined);
      expect(
        (await call("POST", `${flagPath}/status`, { status: "active" })).status,
      ).toBe(404);
      expect(publish).not.toHaveBeenCalled();
      expect(
        (await call("POST", `${flagPath}/status`, { status: "bogus" })).status,
      ).toBe(400);
    }
    {
      mock.clearAllMocks();
      {
        const publish = writer();
        const remove = spyOn(featureFlagDAO, "delete").mockResolvedValue({
          status: "draft",
          deleted: true,
        });

        const response = await call("DELETE", flagPath);
        expect(response.status).toBe(200);
        expect(await response.text()).toBe("");
        expect(remove).toHaveBeenCalledWith(flagId, projectId);
        expect(publish).toHaveBeenCalledWith(changed, etag);

        publish.mockClear();
        remove.mockResolvedValue(undefined);
        expect((await call("DELETE", flagPath)).status).toBe(200);
        expect(publish).not.toHaveBeenCalled();
      }
      {
        mock.clearAllMocks();
        const publish = writer();
        spyOn(featureFlagDAO, "delete").mockResolvedValue({
          status: "active",
          deleted: false,
        });

        expect((await call("DELETE", flagPath)).status).toBe(400);
        expect(publish).not.toHaveBeenCalled();
      }
    }
  });
});

describe("flag delete", () => {
});

describe("flag lookups", () => {
  it("counts flags by status, lists a segment's flags and a flag's segments, and refuses a malformed cursor (400)", async () => {
    {
      writer();
      const counts = spyOn(featureFlagDAO, "countByStatus").mockResolvedValue([
        { status: "draft", count: 1 },
      ]);
      expect(await (await call("GET", `${flagsPath}/counts`)).json()).toEqual([
        { status: "draft", count: 1 },
      ]);
      expect(counts).toHaveBeenCalledWith(projectId);

      const listFlags = spyOn(segmentDAO, "listFlags").mockResolvedValue([
        { id: flagId, key: "checkout" },
      ]);
      expect(
        (await call("GET", `${segmentPath}/flags?limit=1&cursor=${flagId}`))
          .status,
      ).toBe(200);
      expect(listFlags).toHaveBeenCalledWith({
        segmentId,
        projectId,
        cursor: flagId,
        limit: 1,
      });

      const listForFlag = spyOn(segmentDAO, "listForFlag").mockResolvedValue([
        segment,
      ] as never);
      expect(await (await call("GET", `${flagPath}/segments`)).json()).toEqual([
        segment,
      ]);
      expect(listForFlag).toHaveBeenCalledWith(flagId, projectId);
    }
    {
      mock.clearAllMocks();
      writer();
      for (const path of [
        `${flagsPath}?cursor=nope`,
        `${segmentsPath}?cursor=nope`,
        `${segmentPath}/flags?cursor=nope`,
      ])
        expect((await call("GET", path)).status).toBe(400);
    }
  });
});

describe("flag dry-run", () => {
  it("previews a draft as if it were active, serving the default to a flag with no audience and refusing removed fields (400)", async () => {
    {
      writer();
      spyOn(featureFlagDAO, "findById").mockResolvedValue({
        ...flag,
        segments: [segmentId],
        variants: [{ key: "on", name: "On", value: true, weight: 100 }],
      });

      const response = await call("POST", `${flagPath}/dry-run`, {
        targetingKey: "preview-user",
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        key: "checkout",
        variant: "on",
        value: true,
        reason: "SPLIT",
      });
    }
    {
      mock.clearAllMocks();
      writer();
      spyOn(featureFlagDAO, "findById").mockResolvedValue(flag);

      const response = await call("POST", `${flagPath}/dry-run`, {
        targetingKey: "preview-user",
      });
      expect(await response.json()).toMatchObject({
        variant: "default",
        reason: "DEFAULT",
      });
      expect(
        (await call("POST", `${flagPath}/dry-run`, { rolloutPercentage: 25 }))
          .status,
      ).toBe(400);
    }
  });
});

describe("segment routes", () => {
  it("creates a segment in the project, and answers 404 once the project is gone", async () => {
    {
      writer();
      const create = spyOn(segmentDAO, "create").mockResolvedValue(
        segment as never,
      );

      const body = { name: "pro", match: "any", rules: [rule] };
      expect((await call("POST", segmentsPath, body)).status).toBe(200);
      expect(create).toHaveBeenCalledWith({ ...body, projectId });
    }
    {
      mock.clearAllMocks();
      writer();
      spyOn(segmentDAO, "create").mockResolvedValue(undefined);

      expect(
        (await call("POST", segmentsPath, { name: "late", rules: [] })).status,
      ).toBe(404);
    }
  });

  it("refuses invalid rules and match modes on create and patch (400), and lists a page of the project's segments", async () => {
    {
      writer();
      const create = spyOn(segmentDAO, "create");
      const update = spyOn(segmentDAO, "update");

      for (const [invalid, error] of [
        [
          { attribute: "request.headers.x", operator: "equals", value: "1" },
          'must start with "user." or "context."',
        ],
        [
          { attribute: "user.plan", operator: "in", value: "pro" },
          "requires an array value",
        ],
        [
          { attribute: "user.plan", operator: "equals", value: ["pro"] },
          "requires a scalar value",
        ],
        [
          { attribute: "user.plan", operator: "between", value: "1" },
          "Invalid request",
        ],
      ] as const) {
        const created = await call("POST", segmentsPath, {
          name: "bad",
          rules: [invalid],
        });
        expect(created.status).toBe(400);
        expect(((await created.json()) as { error: string }).error).toContain(
          error,
        );
        expect(
          (await call("PATCH", segmentPath, { rules: [invalid] })).status,
        ).toBe(400);
      }
      expect(
        (
          await call("POST", segmentsPath, {
            name: "bad",
            match: "sometimes",
            rules: [],
          })
        ).status,
      ).toBe(400);
      expect(create).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      writer();
      const list = spyOn(segmentDAO, "list").mockResolvedValue([
        segment,
      ] as never);

      const response = await call("GET", `${segmentsPath}?limit=100`);
      expect(await response.json()).toEqual([segment]);
      expect(list).toHaveBeenCalledWith({
        projectId,
        limit: 100,
        cursor: undefined,
      });
    }
  });

  it("patches, 404s and deletes a segment within the project, telling the evaluators only when its audience changes or it is deleted", async () => {
    {
      const publish = writer();
      const update = spyOn(segmentDAO, "update").mockResolvedValue({
        ...segment,
        name: "Renamed",
      } as never);

      const renamed = await call("PATCH", segmentPath, { name: "Renamed" });
      expect(renamed.status).toBe(200);
      expect(await renamed.json()).toMatchObject({ name: "Renamed" });
      expect(update).toHaveBeenCalledWith(segmentId, projectId, {
        name: "Renamed",
      });
      expect(publish).not.toHaveBeenCalled();

      for (const body of [{ rules: [rule] }, { match: "any" }])
        expect((await call("PATCH", segmentPath, body)).status).toBe(200);
      expect(publish).toHaveBeenCalledTimes(2);
    }
    {
      mock.clearAllMocks();
      const publish = writer();
      const update = spyOn(segmentDAO, "update").mockResolvedValue(undefined);

      expect((await call("PATCH", segmentPath, { rules: [] })).status).toBe(404);
      expect(update).toHaveBeenCalledWith(segmentId, projectId, { rules: [] });
      expect(publish).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      const publish = writer();
      const remove = spyOn(segmentDAO, "delete").mockResolvedValue(true);

      const response = await call("DELETE", segmentPath);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("");
      expect(remove).toHaveBeenCalledWith(segmentId, projectId);
      expect(publish).toHaveBeenCalledWith(changed, etag);

      publish.mockClear();
      remove.mockResolvedValue(false);
      expect((await call("DELETE", segmentPath)).status).toBe(200);
      expect(publish).not.toHaveBeenCalled();
    }
  });
});

describe("resolveSegments", () => {
  it("resolves segments: no audience when omitted, another project's refused (400), each requested one kept once in order", async () => {
    {
      const idsInProject = spyOn(segmentDAO, "idsInProject").mockResolvedValue(
        [],
      );
      expect(await resolveSegments(projectId, undefined)).toEqual([]);
      expect(idsInProject).not.toHaveBeenCalled();

      await expectHttpErrorAsync(
        resolveSegments(projectId, [segmentId]),
        400,
        "does not belong to this project",
      );
    }
    {
      mock.clearAllMocks();
      const other = crypto.randomUUID();
      spyOn(segmentDAO, "idsInProject").mockResolvedValue([other, segmentId]);
      expect(
        await resolveSegments(projectId, [segmentId, other, segmentId]),
      ).toEqual([segmentId, other]);
    }
  });
});
