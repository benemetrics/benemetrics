/**
 * Unit coverage for the source-map upload and the ingest-time symbolication
 * path. The HTTP/e2e flows exercise the happy path; these tests cover the
 * branchy resolver code directly.
 */
import { describe, it, expect } from "bun:test";
import {
  sourceMapForStorage,
  storeSourceMaps,
  symbolicateFrames,
} from "../source-maps";
import { appDAO, appSdkDAO } from "db/dao/apps";
import { projectDAO } from "db/dao/projects";
import { sourceMapDAO } from "db/dao/source-maps";
import { uniq } from "./test-helpers";

function mapJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    version: 3,
    file: "app.js",
    sources: ["src/app.ts"],
    sourcesContent: ["line one\nline two\nline three"],
    names: [],
    // One segment on line 0: generated col 0 -> source 0, line 0, col 0.
    mappings: "AAAA",
    ...overrides,
  });
}

async function makeArtifact(
  release: string,
  dist: string | null = null,
  map = mapJson(),
) {
  const project = await projectDAO.create({ name: `SM-${uniq()}` });
  const app = (await appDAO.create({
    projectId: project.id,
    name: `SM App ${uniq()}`,
    platform: "frontend",
  }))!;
  await appSdkDAO.rotateToken(app.id);
  await storeSourceMaps(app.id, [
    {
      release,
      dist,
      filename: "app.js.map",
      debugId: null,
      body: map,
    },
  ]);
  return { app, release };
}

describe("sourceMapForStorage", () => {
  it("rejects anything but a version 3 map with sources and mappings", () => {
    for (const text of [
      "not json",
      "null",
      JSON.stringify({ version: 2 }),
      JSON.stringify({ version: 3, sources: [] }),
      JSON.stringify({ version: 3, mappings: "AAAA" }),
      // Indexed maps the parser cannot read: they would throw at ingest.
      JSON.stringify({
        version: 3,
        sections: [{ offset: { line: 0, column: 0 }, url: "x.map" }],
      }),
      JSON.stringify({ version: 3, sections: [null] }),
      JSON.stringify({
        version: 3,
        sections: [{ map: { version: 3, sources: [], mappings: "" } }],
      }),
    ]) {
      expect(sourceMapForStorage(text)).toBeUndefined();
    }
  });

  it("drops the embedded sources and keeps the rest", () => {
    expect(sourceMapForStorage(mapJson())).toBe(
      mapJson({ sourcesContent: undefined }),
    );
  });

  it("stores an indexed map without its sections' sources and resolves through it", async () => {
    const section = (sources: string[]) => ({
      offset: { line: 0, column: 0 },
      map: {
        version: 3,
        sources,
        sourcesContent: ["secret"],
        mappings: "AAAA",
      },
    });
    const stored = sourceMapForStorage(
      JSON.stringify({ version: 3, sections: [section(["src/app.ts"])] }),
    );
    expect(stored).not.toContain("secret");

    const { app, release } = await makeArtifact(`rel-${uniq()}`, null, stored);
    const payload = eventWith([{ filename: "app.js", lineno: 1, colno: 1 }], {
      release,
    });
    await symbolicateFrames(app.id, payload);
    expect(payload.exception.values[0].stacktrace.frames[0].filename).toBe(
      "src/app.ts",
    );
  });
});

const eventWith = (
  frames: Array<Record<string, unknown>>,
  extra: Record<string, unknown> = {},
): any => ({ ...extra, exception: { values: [{ stacktrace: { frames } }] } });

describe("symbolicateFrames", () => {
  it("is a no-op without a release, exception or maps", async () => {
    const frame = { filename: "app.js", lineno: 1, colno: 1 };
    const appId = crypto.randomUUID();
    for (const payload of [
      eventWith([{ ...frame }]),
      eventWith([{ ...frame }], { release: "missing-release" }),
      { release: "missing-release", exception: "not an object" },
    ]) {
      const before = JSON.stringify(payload);
      await symbolicateFrames(appId, payload);
      expect(JSON.stringify(payload)).toBe(before);
    }
  });

  it("rewrites matching frames in place and drops their minified context", async () => {
    const { app, release } = await makeArtifact(`rel-${uniq()}`);
    // Hand-built SDK fixture: missing frames, stacktraces and positions
    // exercise the no-op paths.
    const payload: any = {
      release,
      exception: {
        values: [
          {
            stacktrace: {
              frames: [
                {
                  filename: "app.js",
                  lineno: 1,
                  colno: 1,
                  function: "a",
                  context_line: "minified",
                  pre_context: ["x"],
                  post_context: ["y"],
                },
                { filename: "other.js", lineno: 1, colno: 1 },
                { filename: "app.js", lineno: 99, colno: 1 },
                { filename: "app.js", lineno: 0, colno: 1 },
                { filename: "app.js", lineno: 1 },
                { lineno: 1, colno: 1 },
              ],
            },
          },
          { stacktrace: {} },
          {},
        ],
      },
    };
    const untouched = structuredClone(
      payload.exception.values[0].stacktrace.frames.slice(1),
    );

    await symbolicateFrames(app.id, payload);
    const frames = payload.exception.values[0]!.stacktrace.frames;
    expect(frames[0]).toEqual({
      filename: "src/app.ts",
      lineno: 1,
      colno: 1,
      function: "a",
    });
    expect(frames.slice(1)).toEqual(untouched);
  });

  it("skips unmapped segments and segments past the sources", async () => {
    for (const map of [
      // A generated-only segment carries no original position.
      mapJson({ mappings: "A" }),
      // A source index outside the sources array.
      mapJson({ sources: [], sourcesContent: [] }),
    ]) {
      const { app, release } = await makeArtifact(`rel-${uniq()}`, null, map);
      const payload = eventWith([{ filename: "app.js", lineno: 1, colno: 1 }], {
        release,
      });
      await symbolicateFrames(app.id, payload);
      expect(payload.exception.values[0].stacktrace.frames[0].filename).toBe(
        "app.js",
      );
    }
  });

  it("skips null frames and still rewrites the rest", async () => {
    const { app, release } = await makeArtifact(`rel-${uniq()}`);
    const payload = eventWith(
      [null, { filename: "app.js", lineno: 1, colno: 1 }] as never,
      {
        release,
      },
    );
    await symbolicateFrames(app.id, payload);
    expect(payload.exception.values[0].stacktrace.frames[1].filename).toBe(
      "src/app.ts",
    );
  });

  it("serves a re-uploaded map instead of the cached parse", async () => {
    const { app, release } = await makeArtifact(`rel-${uniq()}`);
    const resolve = async () => {
      const payload = eventWith([{ filename: "app.js", lineno: 1, colno: 1 }], {
        release,
      });
      await symbolicateFrames(app.id, payload);
      return payload.exception.values[0].stacktrace.frames[0].filename;
    };
    expect(await resolve()).toBe("src/app.ts");

    await storeSourceMaps(app.id, [
      {
        release,
        dist: null,
        filename: "app.js.map",
        debugId: null,
        body: mapJson({ sources: ["src/renamed.ts"] }),
      },
    ]);
    expect(await resolve()).toBe("src/renamed.ts");
  });

  it("matches `~/path` on any host and never guesses between shared names", async () => {
    const release = `rel-${uniq()}`;
    const { app } = await makeArtifact(
      release,
      null,
      mapJson({ sources: ["src/a.ts"] }),
    );
    for (const [filename, source] of [
      ["~/a/app.js.map", "src/a.ts"],
      ["~/b/app.js.map", "src/b.ts"],
    ] as const) {
      await storeSourceMaps(app.id, [
        {
          release,
          dist: null,
          filename,
          debugId: null,
          body: mapJson({ sources: [source] }),
        },
      ]);
    }
    const resolve = async (filename: string) => {
      const payload = eventWith([{ filename, lineno: 1, colno: 1 }], {
        release,
      });
      await symbolicateFrames(app.id, payload);
      return payload.exception.values[0].stacktrace.frames[0].filename;
    };
    // `~/` ignores the scheme, host and query string.
    expect(await resolve("https://cdn.example.com/b/app.js?v=3")).toBe(
      "src/b.ts",
    );
    expect(await resolve("app:///a/app.js")).toBe("src/a.ts");
    // Three maps share the basename `app.js`: no guess.
    expect(await resolve("https://cdn.example.com/c/app.js")).toBe(
      "https://cdn.example.com/c/app.js",
    );
  });

  it("prefers an exact dist match and never applies another dist", async () => {
    const release = `rel-${uniq()}`;
    const { app } = await makeArtifact(
      release,
      "web",
      mapJson({ sources: ["src/web.ts"] }),
    );
    await storeSourceMaps(app.id, [
      {
        release,
        dist: null,
        filename: "app.js.map",
        debugId: null,
        body: mapJson({ sources: ["src/any.ts"] }),
      },
    ]);
    const resolve = async (dist?: string) => {
      const payload = eventWith([{ filename: "app.js", lineno: 1, colno: 1 }], {
        release,
        ...(dist ? { dist } : {}),
      });
      await symbolicateFrames(app.id, payload);
      return payload.exception.values[0].stacktrace.frames[0].filename;
    };
    expect(await resolve("web")).toBe("src/web.ts");
    // Another dist falls back to the dist-less map, never to "web".
    expect(await resolve("ios")).toBe("src/any.ts");
    expect(await resolve()).toBe("src/any.ts");
  });

  it("matches a file by its debug ID, without or over a release", async () => {
    const release = `rel-${uniq()}`;
    const { app } = await makeArtifact(
      release,
      null,
      mapJson({ sources: ["src/by-name.ts"] }),
    );
    const debugId = crypto.randomUUID();
    await storeSourceMaps(app.id, [
      {
        release: null,
        dist: null,
        filename: `~/${debugId}-0.js.map`,
        debugId,
        body: mapJson({ sources: ["src/by-id.ts"] }),
      },
    ]);
    const resolve = async (
      extra: Record<string, unknown>,
      id: string = debugId,
    ) => {
      const payload = eventWith(
        [{ filename: "https://cdn.example.com/app.js", lineno: 1, colno: 1 }],
        {
          ...extra,
          debug_meta: {
            images: [
              {
                type: "sourcemap",
                code_file: "https://cdn.example.com/app.js",
                debug_id: id,
              },
            ],
          },
        },
      );
      await symbolicateFrames(app.id, payload);
      return payload.exception.values[0].stacktrace.frames[0].filename;
    };
    expect(await resolve({})).toBe("src/by-id.ts");
    expect(await resolve({ release })).toBe("src/by-id.ts");
    expect(await resolve({}, debugId.toUpperCase())).toBe("src/by-id.ts");
    // An unknown or malformed debug ID falls back to the release.
    expect(await resolve({ release }, crypto.randomUUID())).toBe(
      "src/by-name.ts",
    );
    expect(await resolve({ release }, "not-a-uuid")).toBe("src/by-name.ts");
  });

  it("moves a re-uploaded map to its new debug ID", async () => {
    const { app, release } = await makeArtifact(`rel-${uniq()}`);
    const [first, second] = [crypto.randomUUID(), crypto.randomUUID()];
    for (const debugId of [first, second]) {
      await storeSourceMaps(app.id, [
        {
          release,
          dist: null,
          filename: "app.js.map",
          debugId,
          body: mapJson(),
        },
      ]);
    }
    expect(await sourceMapDAO.find(app.id, "", [first], [])).toEqual([]);
    expect(await sourceMapDAO.find(app.id, "", [second], [])).toHaveLength(1);
    // Still one map under the release: the upload moved, it did not copy.
    expect(await sourceMapDAO.find(app.id, release, [], ["app.js"])).toHaveLength(1);
  });
});
