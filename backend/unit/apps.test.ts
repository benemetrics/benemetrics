import {
  describe, expect, it, mock,
  spyOn,
} from "bun:test";
import { appAiDAO, appDAO, appSdkDAO, appServiceDAO } from "db/dao/apps";
import { scopeDAO } from "db/dao/permissions/scope";
import * as cache from "../cache";
import { alertRuleDAO } from "db/dao/alerts/rules";
import { api } from "../api";
import { ingest } from "../ingest";
import * as objectStoreModule from "../object-store";
import { replayObjectPrefix } from "../domain/replays";
import { call, signIn } from "./helpers";

const appId = "0190f5a0-0000-7000-8000-00000000000a";
const projectId = "0190f5a0-0000-7000-8000-000000000001";
const publicKey = "0".repeat(32);
const app = {
  id: appId,
  projectId,
  name: "web",
  platform: "service" as const,
  allowedOrigins: [] as string[],
  repoUrl: null,
  repoBranch: null,
  publicKey,
  updatedAt: "2026-12-09T00:00:00.000Z",
};
const logConfig = {
  format: "json",
  regex: "",
  mappings: [],
  unmapped: "drop",
  version: 1,
};
const reach = (writable = true) =>
  spyOn(scopeDAO, "app").mockResolvedValue({ projectId, writable });
const reachProject = () =>
  spyOn(scopeDAO, "check").mockResolvedValue({ writable: true });
const appPath = `/api/projects/${projectId}/apps/${appId}`;
// A foreign key violation as Bun SQL reports it.
const foreignKeyViolation = Object.assign(new Error("violates"), {
  errno: "23503",
  constraint: "app_services_app_id_platform_apps_id_platform_fkey",
});

describe("app routes", () => {
  it("renames an app refusing any other field, leaves the repository to the admin route, and accepts allowed origins only as a browser writes them, 50 at most, on a frontend app (400)", async () => {
    {
      signIn();
      reach();
      const update = spyOn(appDAO, "update").mockResolvedValue(app);

      expect(
        (await call("PATCH", `/api/apps/${appId}`, { name: " web " })).status,
      ).toBe(200);
      expect(update).toHaveBeenCalledWith(appId, { name: "web" });
      expect(
        (
          await call("PATCH", `/api/apps/${appId}`, {
            name: "web",
            platform: "frontend",
          })
        ).status,
      ).toBe(400);
      expect(update).toHaveBeenCalledTimes(1);
    }
    {
      mock.clearAllMocks();
      signIn();
      reach();
      const update = spyOn(appDAO, "update").mockResolvedValue(app);
      for (const body of [
        { name: "web", repoUrl: "https://github.com/o/r" },
        { name: "web", repoBranch: "main" },
        { repoUrl: "https://github.com/o/r" },
      ])
        expect((await call("PATCH", `/api/apps/${appId}`, body)).status).toBe(400);
      expect(update).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      signIn();
      reach();
      const update = spyOn(appDAO, "update").mockResolvedValue(app);

      for (const origin of [
        "*",
        "shop.example",
        "https://shop.example/",
        "https://shop.example/path",
        "https://SHOP.example",
        "https://shop.example:443",
        "ftp://shop.example",
        "https://",
      ])
        expect(
          (await call("PATCH", `/api/apps/${appId}`, { name: "web", allowedOrigins: [origin] }))
            .status,
        ).toBe(400);
      expect(
        (
          await call("PATCH", `/api/apps/${appId}`, {
            name: "web",
            allowedOrigins: Array.from({ length: 51 }, (_, i) => `https://s${i}.example`),
          })
        ).status,
      ).toBe(400);
      expect(update).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      signIn();
      reach();
      spyOn(appDAO, "update").mockRejectedValue(
        Object.assign(new Error("violates"), {
          errno: "23514",
          constraint: "apps_allowed_origins_frontend",
        }),
      );

      const response = await call("PATCH", `/api/apps/${appId}`, {
        name: "api",
        allowedOrigins: ["https://shop.example"],
      });

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "Only frontend apps have allowed origins" });
    }
  });

  it("saves the allowed origins of an app and forgets its cached key, as it does the old key's cached app on a key rotation", async () => {
    {
      signIn();
      reach();
      const origins = ["https://shop.example", "http://localhost:3000"];
      const update = spyOn(appDAO, "update").mockResolvedValue({
        ...app,
        allowedOrigins: origins,
      });
      const forget = spyOn(cache, "forget");

      const response = await call("PATCH", `/api/apps/${appId}`, {
        name: "web",
        allowedOrigins: origins,
      });

      expect(response.status).toBe(200);
      expect(update).toHaveBeenCalledWith(appId, { name: "web", allowedOrigins: origins });
      expect(forget).toHaveBeenCalledWith(cache.keys.apps.byPublicKey(publicKey));
    }
    {
      mock.clearAllMocks();
      signIn();
      reach();
      const rotated = { ...app, publicKey: "1".repeat(32) };
      spyOn(appDAO, "rotatePublicKey").mockResolvedValue({
        ...rotated,
        oldPublicKey: publicKey,
      });
      const forget = spyOn(cache, "forget");

      const response = await call("POST", `/api/apps/${appId}/rotate-key`);

      expect(await response.json()).toEqual(rotated);
      expect(forget).toHaveBeenCalledWith(cache.keys.apps.byPublicKey(publicKey));
    }
  });

  it("trims app and rule names to 1-200 characters, refuses a body that is not JSON, a malformed issue or rule cursor, non-ISO event bounds, and a log setup over 100 mappings (400)", async () => {
    {
      signIn();
      reach();
      const update = spyOn(appDAO, "update").mockResolvedValue(app);
      const create = spyOn(alertRuleDAO, "create").mockResolvedValue({} as never);

      for (const name of ["   ", "x".repeat(201)]) {
        expect((await call("PATCH", `/api/apps/${appId}`, { name })).status).toBe(
          400,
        );
        expect(
          (
            await call("POST", `/api/apps/${appId}/rules`, {
              name,
              trigger: "new_issue",
            })
          ).status,
        ).toBe(400);
      }
      const notJson = await api.handle(
        new Request(`http://unit/api/apps/${appId}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: "not json",
        }),
      );
      expect(notJson.status).toBe(400);
      expect(update).not.toHaveBeenCalled();

      await call("POST", `/api/apps/${appId}/rules`, {
        name: "  On new issue ",
        trigger: "new_issue",
      });
      expect(create.mock.calls[0]![0].name).toBe("On new issue");
    }
    {
      mock.clearAllMocks();
      signIn();
      reach();
      const cursor = (value: unknown) =>
        encodeURIComponent(Buffer.from(JSON.stringify(value)).toString("base64"));

      for (const path of [
        ...(
          [
            [{}, "new"],
            [5, "new"],
            [{ value: "not-a-date", fingerprint: "x" }, "new"],
            [{ value: "abc", fingerprint: "x" }, "frequent"],
          ] as const
        ).map(([value, sort]) => `issues?sort=${sort}&cursor=${cursor(value)}`),
        "rules?cursor=x",
        "events?since=garbage",
        "events?until=garbage",
      ])
        expect((await call("GET", `/api/apps/${appId}/${path}`)).status).toBe(
          400,
        );
    }
    {
      mock.clearAllMocks();
      signIn();
      reach();
      spyOn(appServiceDAO, "set").mockResolvedValue({ publicKey } as never);
      const mappings = (count: number) => ({
        ...logConfig,
        mappings: Array.from({ length: count }, () => ({
          target: "message",
          kind: "field",
          source: "msg",
        })),
      });

      for (const [body, status] of [
        [mappings(100), 200],
        [mappings(101), 400],
      ] as const)
        expect(
          (await call("PUT", `/api/apps/${appId}/log-config`, body)).status,
        ).toBe(status);
    }
  });

  it("answers 404 when the app is gone after the access check, and for an app out of reach", async () => {
    {
      signIn();
      reach();
      spyOn(appDAO, "update").mockResolvedValue(undefined);
      spyOn(appDAO, "rotatePublicKey").mockResolvedValue(undefined);
      spyOn(appDAO, "findById").mockResolvedValue(undefined);

      for (const [method, path, body] of [
        ["GET", "", undefined],
        ["PATCH", "", { name: "renamed" }],
        ["POST", "/rotate-key", undefined],
      ] as const)
        expect(
          (await call(method, `/api/apps/${appId}${path}`, body)).status,
        ).toBe(404);
    }
    {
      mock.clearAllMocks();
      signIn();
      spyOn(scopeDAO, "app").mockResolvedValue(undefined);

      expect((await call("GET", `/api/apps/${appId}`)).status).toBe(404);
    }
  });

  it("saves a log setup and forgets the ingest app's cached value, rejecting a malformed one or an unsupported regex (400)", async () => {
    {
      signIn();
      reach();
      const set = spyOn(appServiceDAO, "set").mockResolvedValue({
        logConfig,
        publicKey,
      } as never);
      const forget = spyOn(cache, "forget");

      const response = await call("PUT", `/api/apps/${appId}/log-config`, {
        ...logConfig,
        format: "regex",
        regex: "^(?<ts>\\S+) (?<level>\\w+) (?<msg>.*)$",
      });

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ logConfig });
      expect(set.mock.calls[0]![1].logConfig!.regex).toContain("(?<msg>");
      expect(forget).toHaveBeenCalledWith(cache.keys.apps.byPublicKey(publicKey));
    }
    {
      mock.clearAllMocks();
      signIn();
      reach();
      const set = spyOn(appServiceDAO, "set");

      for (const body of [
        { format: "xml" },
        { mappings: [{ target: "message", kind: "magic" }] },
        { version: 0 },
        { format: "regex", regex: "(?<m>a(?=b))" },
      ])
        expect(
          (
            await call("PUT", `/api/apps/${appId}/log-config`, {
              ...logConfig,
              ...body,
            })
          ).status,
        ).toBe(400);
      expect(set).not.toHaveBeenCalled();
    }
  });

  it("saves an AI setup for an admin and forgets the cached key, rejecting a malformed one or an unsupported redaction (400), a non-ai app (409), and anyone but an admin (403)", async () => {
    {
      signIn({ groups: [process.env.OIDC_ADMIN_GROUP ?? "admin"] });
      reach();
      const aiConfig = {
        contentMode: "redacted",
        redactions: ["\\d{16}"],
      };
      const set = spyOn(appAiDAO, "set").mockResolvedValue({
        aiConfig,
        publicKey,
      } as never);
      const forget = spyOn(cache, "forget");

      const response = await call("PUT", `/api/apps/${appId}/ai-config`, aiConfig);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ aiConfig });
      expect(set).toHaveBeenCalledWith(appId, { aiConfig });
      expect(forget).toHaveBeenCalledWith(cache.keys.apps.byPublicKey(publicKey));
    }
    {
      mock.clearAllMocks();
      signIn();
      reach();
      const set = spyOn(appAiDAO, "set");
      expect(
        (await call("PUT", `/api/apps/${appId}/ai-config`, { contentMode: "full", redactions: [] })).status,
      ).toBe(403);
      expect(set).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      signIn({ groups: [process.env.OIDC_ADMIN_GROUP ?? "admin"] });
      reach();
      const set = spyOn(appAiDAO, "set");
      const valid = { contentMode: "off", redactions: [] };

      for (const body of [
        { contentMode: "everything" },
        { redactions: ["(?<m>a(?=b))"] },
        { prices: [] },
        { redactions: Array.from({ length: 51 }, () => "a") },
      ])
        expect(
          (await call("PUT", `/api/apps/${appId}/ai-config`, { ...valid, ...body }))
            .status,
        ).toBe(400);
      expect(set).not.toHaveBeenCalled();

      set.mockRejectedValue(
        new Error("Failed query", { cause: foreignKeyViolation }),
      );
      expect(
        (await call("PUT", `/api/apps/${appId}/ai-config`, valid)).status,
      ).toBe(409);
    }
  });

  it("answers 409 for a setup on an app that is not a service app, and 400 for logs of an app without a log setup", async () => {
    {
      signIn();
      reach();
      spyOn(appServiceDAO, "set").mockRejectedValue(
        new Error("Failed query", { cause: foreignKeyViolation }),
      );

      expect(
        (await call("PUT", `/api/apps/${appId}/log-config`, logConfig)).status,
      ).toBe(409);
    }
    {
      mock.clearAllMocks();
      spyOn(appDAO, "findByPublicKey").mockResolvedValue({
        ...app,
        platform: "backend",
        logConfig: null,
        aiConfig: null,
      });

      const response = await ingest.handle(
        new Request(`http://unit/api/${projectId}/logs?sentry_key=${publicKey}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ message: "x" }),
        }),
      );

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: "Logs need a service app with a saved log setup",
      });
    }
  });

  it("deletes an app, its purge due in an hour if asked, forgetting its keys, answers 200 for one already gone, refuses without write access (403) and an unknown purge value (400)", async () => {
    {
      signIn();
      reachProject();
      const remove = spyOn(appDAO, "delete").mockResolvedValue([
        { id: appId, publicKey, tokenHash: "h" },
      ]);
      const forget = spyOn(cache, "forget");

      expect((await call("DELETE", `${appPath}?purge=true`)).status).toBe(200);
      expect(remove).toHaveBeenCalledWith(appId, projectId, 3_600_000);
      expect(forget).toHaveBeenCalledWith(
        cache.keys.scopes,
        cache.keys.apps.byPublicKey(publicKey),
        cache.keys.apps.byToken("h"),
      );
    }
    {
      mock.clearAllMocks();
      signIn();
      reachProject();
      const remove = spyOn(appDAO, "delete").mockResolvedValue([]);
      const forget = spyOn(cache, "forget");

      expect((await call("DELETE", appPath)).status).toBe(200);
      expect(remove).toHaveBeenCalledWith(appId, projectId, undefined);
      expect(forget).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      signIn();
      const check = spyOn(scopeDAO, "check").mockResolvedValue({
        writable: false,
      });
      const remove = spyOn(appDAO, "delete");

      expect((await call("DELETE", appPath)).status).toBe(403);
      check.mockResolvedValue(undefined);
      expect((await call("DELETE", appPath)).status).toBe(200);
      expect(remove).not.toHaveBeenCalled();
    }
    {
      mock.clearAllMocks();
      signIn();
      reachProject();
      const remove = spyOn(appDAO, "delete");

      expect((await call("DELETE", `${appPath}?purge=yes`)).status).toBe(400);
      expect(remove).not.toHaveBeenCalled();
    }
  });
});

describe("admin source map token routes", () => {
  it("returns the current token's prefix and last use or 404, rotates an SDK app's token forgetting the old one, and gives a service app no token (400)", async () => {
    {
      signIn({ groups: ["admin"] });
      const token = { tokenPrefix: "smt_abcd", lastUsedAt: null };
      const findToken = spyOn(appSdkDAO, "findToken").mockResolvedValue(token);
      const get = () => call("GET", `/api/apps/${appId}/source-map-token`);

      expect(await (await get()).json()).toEqual(token);
      findToken.mockResolvedValue(undefined);
      expect((await get()).status).toBe(404);
    }
    {
      mock.clearAllMocks();
      signIn({ groups: ["admin"] });
      spyOn(appSdkDAO, "rotateToken").mockResolvedValue({
        token: "smt_new",
        tokenPrefix: "smt_new",
        lastUsedAt: null,
        oldTokenHash: "old",
      });
      const forget = spyOn(cache, "forget");

      const response = await call(
        "POST",
        `/api/apps/${appId}/source-map-token/rotate`,
      );

      expect(await response.json()).toEqual({
        token: "smt_new",
        tokenPrefix: "smt_new",
        lastUsedAt: null,
      });
      expect(forget).toHaveBeenCalledWith(cache.keys.apps.byToken("old"));
    }
    {
      mock.clearAllMocks();
      signIn({ groups: ["admin"] });
      const rotateToken = spyOn(appSdkDAO, "rotateToken").mockResolvedValue(null);
      const rotate = () =>
        call("POST", `/api/apps/${appId}/source-map-token/rotate`);

      expect((await rotate()).status).toBe(400);
      rotateToken.mockResolvedValue(undefined);
      expect((await rotate()).status).toBe(404);
    }
  });
});

describe("admin app repository route", () => {
  const path = `/api/apps/${appId}/repository`;
  const repo = { repoUrl: "https://github.com/acme/shop", repoBranch: "release/1.2" };

  it("saves the repository, or clears it, and answers it", async () => {
    signIn({ groups: ["admin"] });
    const update = spyOn(appDAO, "update").mockImplementation((async (_id: string, data: object) => data) as never);
    for (const body of [repo, { repoUrl: null, repoBranch: null }, { repoUrl: repo.repoUrl, repoBranch: null }]) {
      const response = await call("PUT", path, body);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(body);
      expect(update).toHaveBeenLastCalledWith(appId, body);
    }
  });

  it("is for admins only, even for a writer of the project (403)", async () => {
    signIn();
    reach();
    const update = spyOn(appDAO, "update");
    expect((await call("PUT", path, repo)).status).toBe(403);
    expect(update).not.toHaveBeenCalled();
  });

  it("refuses a URL that is not https://host/owner/repo, a bad branch and a partial body (400)", async () => {
    signIn({ groups: ["admin"] });
    const update = spyOn(appDAO, "update").mockImplementation((async (_id: string, data: object) => data) as never);
    for (const repoUrl of [
      "javascript:alert(1)",
      "http://github.com/o/r",
      "https://user:pw@github.com/o/r",
      "https://github.com/o/r?x=1",
      "https://github.com/o/r#x",
      "https://github.com/o/r/tree/main",
      "https://github.com/o/../r",
      "https://github.com/o",
      "https://github.com/o/r/",
      "https://github.com/o/r.git",
      "",
    ])
      expect((await call("PUT", path, { ...repo, repoUrl })).status).toBe(400);
    for (const repoBranch of ["my branch", "a\tb", "a..b", "", "x".repeat(256)])
      expect((await call("PUT", path, { ...repo, repoBranch })).status).toBe(400);
    for (const body of [{ repoUrl: repo.repoUrl }, { repoBranch: "main" }, {}, { ...repo, name: "x" }])
      expect((await call("PUT", path, body)).status).toBe(400);
    expect(update).not.toHaveBeenCalled();
    expect((await call("PUT", path, repo)).status).toBe(200);
  });

  it("answers 404 when the app is gone", async () => {
    signIn({ groups: ["admin"] });
    spyOn(appDAO, "update").mockResolvedValue(undefined);
    expect((await call("PUT", path, repo)).status).toBe(404);
  });
});

describe("app replay route", () => {
  const replayId = "r-1";
  const prefix = replayObjectPrefix(projectId, appId, replayId);
  const replay = (query = "") =>
    call("GET", `/api/apps/${appId}/replays/${replayId}${query}`);

  it("lists the app's own replay segments a page at a time with presigned URLs, refusing a cursor outside the app's replay (400), and answering 503 when object storage fails", async () => {
    {
      signIn();
      reach();
      const list = mock(async () => ({
        contents: [
          { key: `${prefix}1.json`, size: 3 },
          { key: `${prefix}2.json` },
        ],
        isTruncated: true,
      }));
      spyOn(objectStoreModule, "objectStore").mockReturnValue({
        list,
        presign: (key: string) => `https://s3/${key}`,
      } as never);

      const body = (await (
        await replay(`?limit=500&cursor=${prefix}0.json`)
      ).json()) as {
        expiresAt: string;
        segments: unknown[];
        nextCursor: string;
        hasMore: boolean;
      };

      // The prefix comes from the scope-checked app, never the request.
      expect(list).toHaveBeenCalledWith({
        prefix,
        maxKeys: 50,
        startAfter: `${prefix}0.json`,
      });
      expect(body).not.toHaveProperty("available");
      expect(body).toMatchObject({
        segments: [
          { key: `${prefix}1.json`, url: `https://s3/${prefix}1.json`, bytes: 3 },
          { key: `${prefix}2.json`, url: `https://s3/${prefix}2.json`, bytes: 0 },
        ],
        nextCursor: `${prefix}2.json`,
        hasMore: true,
      });
      expect(Date.parse(body.expiresAt)).toBeGreaterThan(Date.now());
    }
    {
      mock.clearAllMocks();
      {
        signIn();
        reach();
        const other = replayObjectPrefix(projectId, crypto.randomUUID(), replayId);
        expect((await replay(`?cursor=${other}1.json`)).status).toBe(400);
      }
      {
        mock.clearAllMocks();
        signIn();
        reach();
        spyOn(console, "error").mockImplementation(() => {});
        spyOn(objectStoreModule, "objectStore").mockReturnValue({
          list: async () => Promise.reject(new Error("down")),
        } as never);

        const response = await replay();
        expect(response.status).toBe(503);
        expect(await response.json()).toEqual({
          error: "Replay storage temporarily unavailable",
        });
      }
    }
  });
});

describe("app live routes", () => {
  it("ask for a token (401) and for access to the app (404)", async () => {
    for (const path of ["issues/live", "events/live"])
      expect((await call("GET", `/api/apps/${appId}/${path}`)).status).toBe(
        401,
      );
    signIn();
    spyOn(scopeDAO, "app").mockResolvedValue(undefined);
    for (const path of ["issues/live", "events/live"])
      expect((await call("GET", `/api/apps/${appId}/${path}`)).status).toBe(
        404,
      );
  });
});
