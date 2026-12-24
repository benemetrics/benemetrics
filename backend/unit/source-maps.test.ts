/**
 * Source map storage and ingest-time symbolication, over an in-memory store
 * of map rows and bodies standing in for Postgres and S3. The fake `find`
 * filters as the SQL does (debug IDs, or the release's maps with a given
 * basename), so the basenames symbolication asks for are checked too.
 */
import {
  beforeEach, describe, it, expect,
  spyOn, mock,
} from "bun:test";
import {
  sourceMapForStorage, loadSources, sourcesFromMap, storeSourceMaps,
  symbolicateFrames,
} from "../source-maps";
import { sourceMapDAO } from "db/dao/source-maps";
import * as objectStoreModule from "../object-store";

const cache = await import("../cache");
const { keys } = cache;

type Row = Awaited<ReturnType<typeof sourceMapDAO.find>>[number];
let rows: Row[];
let bodies: Map<string, string>;
let sizes: Map<string, number>;
let reads: string[];

beforeEach(() => {
  rows = [];
  bodies = new Map();
  sizes = new Map();
  reads = [];
  spyOn(objectStoreModule, "objectStore").mockReturnValue({
    write: async (key: string, body: string) => void bodies.set(key, body),
    delete: async (key: string) => void bodies.delete(key),
    file: (key: string) => ({
      stat: async () => {
        reads.push(`stat ${key}`);
        const body = bodies.get(key);
        if (body === undefined)
          throw Object.assign(new Error("missing"), { code: "NoSuchKey" });
        return { size: sizes.get(key) ?? body.length };
      },
      text: async () => {
        reads.push(`text ${key}`);
        const body = bodies.get(key);
        if (body === undefined)
          throw Object.assign(new Error("missing"), { code: "NoSuchKey" });
        return body;
      },
    }),
  } as never);
  // One row per (app, release, dist, filename); a re-upload replaces it.
  spyOn(sourceMapDAO, "create").mockImplementation((async (
    appId: string,
    maps: Parameters<typeof sourceMapDAO.create>[1],
  ) =>
    maps.map((map) => {
      rows = rows.filter(
        (row) =>
          !(
            row.appId === appId &&
            row.release === map.release &&
            row.dist === map.dist &&
            row.filename === map.filename
          ),
      );
      const row = { ...map, appId, id: Bun.randomUUIDv7() } as Row;
      rows.push(row);
      return { id: row.id };
    })) as never);
  spyOn(sourceMapDAO, "find").mockImplementation((async (
    appId: string,
    release: string | null,
    debugIds: string[],
    basenames: string[],
  ) =>
    rows
      .filter(
        (row) =>
          row.appId === appId &&
          ((row.debugId !== null && debugIds.includes(row.debugId)) ||
            (row.release === release &&
              basenames.includes(
                row.filename
                  .replace(/\.map$/, "")
                  .split(/[\\/]/)
                  .at(-1)!,
              ))),
      )
      .toReversed()) as never);
  spyOn(sourceMapDAO, "list").mockImplementation((async (appId: string) =>
    rows.filter((row) => row.appId === appId).toReversed()) as never);
});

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
  const app = { id: crypto.randomUUID() };
  await storeSourceMaps(app.id, [
    { release, dist, filename: "app.js.map", debugId: null, body: map },
  ]);
  return { app, release };
}

const uniq = () => crypto.randomUUID().slice(0, 8);

describe("sourceMapForStorage", () => {
  it("stores a map for storage: rejects anything but a version 3 map with sources and mappings, drops the embedded sources and keeps the rest, and stores an indexed map without its sections' sources and resolves through it", async () => {
    {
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
    }
    {
      mock.clearAllMocks();
      expect(sourceMapForStorage(mapJson())).toBe(
        mapJson({ sourcesContent: undefined }),
      );
    }
    {
      mock.clearAllMocks();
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
    }
  });
});

const eventWith = (
  frames: Array<Record<string, unknown>>,
  extra: Record<string, unknown> = {},
): any => ({ ...extra, exception: { values: [{ stacktrace: { frames } }] } });

const flat = (sources: string[], contents: (string | null)[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({ version: 3, sources, sourcesContent: contents, names: [], mappings: "AAAA", ...extra });

describe("sourcesFromMap", () => {
  it("keys the sources exactly as symbolication names a frame's file (sourceRoot, webpack prefixes)", async () => {
    for (const map of [
      flat(["a.ts"], ["A"], { sourceRoot: "src/" }),
      flat(["webpack:///./src/b.ts"], ["B"]),
      flat(["../../src/c.ts"], ["C"]),
    ]) {
      const { app } = await makeArtifact("r", null, map);
      const payload = {
        release: "r",
        exception: { values: [{ stacktrace: { frames: [{ filename: "app.js", lineno: 1, colno: 1 }] } }] },
      };
      await symbolicateFrames(app.id, payload);
      const key = Object.keys(sourcesFromMap(map)!)[0]!;
      expect(payload.exception.values[0]!.stacktrace.frames[0]!.filename).toBe(key);
    }
  });

  it("skips node_modules, vendor, webpack runtime, ignoreList entries, null content and files over 200 KB, drops a key that appears twice with different content, reads an indexed map's sections, and returns undefined when nothing is left or the text is not a map", () => {
    const big = "x".repeat(200_001);
    expect(
      sourcesFromMap(
        flat(
          ["src/ok.ts", "../node_modules/zod/a.js", "vendor/b.js", "webpack:///webpack/bootstrap", "src/ignored.ts", "src/null.ts", "src/big.ts"],
          ["ok", "z", "v", "w", "ig", null, big],
          { ignoreList: [4] },
        ),
      ),
    ).toEqual({ "src/ok.ts": "ok" });
    expect(sourcesFromMap(flat(["a.ts"], ["a"], { x_google_ignoreList: [0] }))).toBeUndefined();
    expect(
      sourcesFromMap(flat(["a.ts", "a.ts", "b.ts", "b.ts"], ["one", "two", "same", "same"])),
    ).toEqual({ "b.ts": "same" });
    const section = (map: object) => ({ offset: { line: 0, column: 0 }, map });
    const indexed = JSON.stringify({
      version: 3,
      sections: [
        section({ version: 3, sources: ["bad1.ts", "bad2.ts"], sourcesContent: [], names: [], mappings: "AAAA" }),
        section({ version: 3, sources: ["good.ts"], sourcesContent: ["G"], names: [], mappings: "AAAA" }),
      ],
    });
    expect(sourcesFromMap(indexed)).toEqual({ "good.ts": "G" });
    expect(sourcesFromMap(flat(["a.ts"], [null]))).toBeUndefined();
    expect(sourcesFromMap("not json")).toBeUndefined();
    expect(sourcesFromMap(JSON.stringify({ version: 3, sources: ["a.ts"], mappings: "AAAA" }))).toBeUndefined();
  });

  it("caps the serialized blob at 4 MB, keeping the first files", () => {
    const names = Array.from({ length: 25 }, (_, i) => `f${i}.ts`);
    const result = sourcesFromMap(flat(names, names.map(() => "y".repeat(190_000))))!;
    const keys = Object.keys(result);
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(4 * 2 ** 20);
    expect(keys.length).toBeGreaterThan(18);
    expect(keys.length).toBeLessThan(25);
    expect(keys).toEqual(names.slice(0, keys.length));
  });
});

describe("storeSourceMaps", () => {
  it("writes the sources blob named by its own hash and sets sourcesChecksum, null without sources", async () => {
    const appId = crypto.randomUUID();
    const sources = { "src/a.ts": "const a = 1;" };
    await storeSourceMaps(appId, [
      { release: "1", dist: null, filename: "a.js.map", debugId: null, body: "{}", sources },
      { release: "1", dist: null, filename: "b.js.map", debugId: null, body: "{}", sources: undefined },
    ]);
    const hash = Bun.SHA256.hash(JSON.stringify(sources), "hex");
    expect(bodies.get(`sourcemaps/${appId}/${hash}.sources`)).toBe(JSON.stringify(sources));
    const byName = Object.fromEntries(rows.map((row) => [row.filename, row]));
    expect(byName["a.js.map"]!.sourcesChecksum).toBe(hash);
    expect(byName["b.js.map"]!.sourcesChecksum ?? null).toBeNull();
    expect("sources" in byName["a.js.map"]!).toBe(false);
  });

  it("clears sourcesChecksum when a re-upload has no sources", async () => {
    const appId = crypto.randomUUID();
    const map = { release: "1", dist: null, filename: "a.js.map", debugId: null, body: "{}" };
    await storeSourceMaps(appId, [{ ...map, sources: { "a.ts": "x" } }]);
    expect(rows[0]!.sourcesChecksum).not.toBeNull();
    await storeSourceMaps(appId, [map]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.sourcesChecksum ?? null).toBeNull();
  });

  it("stores the bodies once, and deletes them again for a deleted app", async () => {
    const appId = crypto.randomUUID();
    await storeSourceMaps(appId, [
      {
        release: "1",
        dist: null,
        filename: "a.js.map",
        debugId: null,
        body: "{}",
      },
      {
        release: "1",
        dist: null,
        filename: "b.js.map",
        debugId: null,
        body: "{}",
      },
    ]);
    expect([...bodies.keys()]).toEqual([
      `sourcemaps/${appId}/${Bun.SHA256.hash("{}", "hex")}`,
    ]);

    // No SDK row (the app is gone): no rows, so the bodies go too.
    spyOn(sourceMapDAO, "create").mockResolvedValue([]);
    await storeSourceMaps(crypto.randomUUID(), [
      {
        release: "1",
        dist: null,
        filename: "a.js.map",
        debugId: null,
        body: "[]",
      },
    ]);
    expect(bodies.size).toBe(1);
  });
});

describe("symbolicateFrames sources_checksum", () => {
  const sources = { "src/app.ts": "line one" };
  const hash = Bun.SHA256.hash(JSON.stringify(sources), "hex");
  const frame = () => ({ filename: "app.js", lineno: 1, colno: 1 });

  it("sets it on a symbolicated frame from the matched map row", async () => {
    const release = `rel-${uniq()}`;
    const app = { id: crypto.randomUUID() };
    await storeSourceMaps(app.id, [
      { release, dist: null, filename: "app.js.map", debugId: null, body: mapJson(), sources },
    ]);
    const payload = eventWith([frame()], { release });
    await symbolicateFrames(app.id, payload);
    expect(payload.exception.values[0].stacktrace.frames[0]).toMatchObject({
      filename: "src/app.ts",
      sources_checksum: hash,
    });
  });

  it("with keepChecksums, resolves a frame left unresolved and leaves a stamped one as it is", async () => {
    const release = `rel-${uniq()}`;
    const app = { id: crypto.randomUUID() };
    await storeSourceMaps(app.id, [
      { release, dist: null, filename: "app.js.map", debugId: null, body: mapJson(), sources },
    ]);
    const stamped = { ...frame(), filename: "src/old.ts", sources_checksum: "earlier" };
    const payload = eventWith([stamped, frame()], { release });
    await symbolicateFrames(app.id, payload, true);
    expect(payload.exception.values[0].stacktrace.frames).toMatchObject([
      { filename: "src/old.ts", lineno: 1, sources_checksum: "earlier" },
      { filename: "src/app.ts", sources_checksum: hash },
    ]);
  });

  it("with keepChecksums, queries nothing when every frame is stamped", async () => {
    const find = spyOn(sourceMapDAO, "find");
    const payload = eventWith([{ ...frame(), sources_checksum: "earlier" }], { release: `rel-${uniq()}` });
    await symbolicateFrames(crypto.randomUUID(), payload, true);
    expect(find).not.toHaveBeenCalled();
    find.mockRestore();
  });

  it("sets it for a frame matched by debug ID alone", async () => {
    const app = { id: crypto.randomUUID() };
    const debugId = crypto.randomUUID();
    await storeSourceMaps(app.id, [
      { release: null, dist: null, filename: `~/${debugId}-0.js.map`, debugId, body: mapJson(), sources },
    ]);
    const payload = eventWith([{ ...frame(), filename: "https://cdn.example.com/app.js" }], {
      debug_meta: { images: [{ type: "sourcemap", code_file: "https://cdn.example.com/app.js", debug_id: debugId }] },
    });
    await symbolicateFrames(app.id, payload);
    expect(payload.exception.values[0].stacktrace.frames[0].sources_checksum).toBe(hash);
  });

  it("removes a client-sent sources_checksum from every frame, even with no release and no debug IDs, tolerates frames that are not an array, and leaves it unset when the matched row has no sources, replacing a forged value", async () => {
    {
      const forged = { ...frame(), sources_checksum: "aaaa" };
      for (const extra of [{}, { release: `rel-${uniq()}` }]) {
        const payload = eventWith([forged, { ...forged, filename: "other.js" }], extra);
        await symbolicateFrames(crypto.randomUUID(), payload);
        for (const f of payload.exception.values[0].stacktrace.frames)
          expect("sources_checksum" in f).toBe(false);
      }
    }
    {
      mock.clearAllMocks();
      const forged = { ...frame(), sources_checksum: "aaaa" };
      const payload = eventWith([forged]);
      payload.exception.values.unshift({ stacktrace: { frames: {} } }, { stacktrace: { frames: "x" } }, null);
      await symbolicateFrames(crypto.randomUUID(), payload);
      expect("sources_checksum" in payload.exception.values[3].stacktrace.frames[0]).toBe(false);
    }
    {
      mock.clearAllMocks();
      const { app, release } = await makeArtifact(`rel-${uniq()}`);
      const payload = eventWith([{ ...frame(), sources_checksum: "forged" }], { release });
      await symbolicateFrames(app.id, payload);
      const result = payload.exception.values[0].stacktrace.frames[0];
      expect(result.filename).toBe("src/app.ts");
      expect("sources_checksum" in result).toBe(false);
    }
  });
});

describe("symbolicateFrames", () => {
  it("is a no-op without a release, exception or maps, skips unmapped segments, segments past the sources and null frames, still rewriting the rest", async () => {
    {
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
    }
    {
      mock.clearAllMocks();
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
    }
    {
      mock.clearAllMocks();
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

  it("matches `~/path` on any host without guessing between shared names, prefers an exact dist match never applying another dist, and matches a file by its debug ID without or over a release", async () => {
    {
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
    }
    {
      mock.clearAllMocks();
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
    }
    {
      mock.clearAllMocks();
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
    }
  });
});

describe("symbolicateFrames through the cache", () => {
  const frames = [{ filename: "app.js", lineno: 1, colno: 1 }];

  it("reads the app's maps from one cached tree and matches on them without asking Postgres for the event's names", async () => {
    const { app, release } = await makeArtifact(`rel-${uniq()}`);
    const cached = spyOn(cache, "cached");
    const find = spyOn(sourceMapDAO, "find");
    const payload = eventWith(frames, { release });
    await symbolicateFrames(app.id, payload);
    expect(cached.mock.calls.map(([root]) => root)).toEqual([keys.sourceMaps(app.id)]);
    expect(find).not.toHaveBeenCalled();
    expect(payload.exception.values[0].stacktrace.frames[0].filename).toBe("src/app.ts");
  });

  it("symbolicates from the cached rows alone", async () => {
    const { app, release } = await makeArtifact(`rel-${uniq()}`);
    const held = rows.slice();
    spyOn(cache, "cached").mockResolvedValue({ maps: held } as never);
    const list = spyOn(sourceMapDAO, "list");
    const payload = eventWith(frames, { release });
    await symbolicateFrames(app.id, payload);
    expect(list).not.toHaveBeenCalled();
    expect(payload.exception.values[0].stacktrace.frames[0].filename).toBe("src/app.ts");
  });

  it("caches an app with no maps as an empty list, so its events cost no query", async () => {
    const cached = spyOn(cache, "cached");
    const find = spyOn(sourceMapDAO, "find");
    await symbolicateFrames(crypto.randomUUID(), eventWith(frames, { release: `rel-${uniq()}` }));
    const [, loads] = cached.mock.calls[0]!;
    expect(await loads.maps!()).toEqual([]);
    expect(find).not.toHaveBeenCalled();
  });

  it("does not cache an app with as many maps as one query can return, and filters in Postgres for it instead", async () => {
    const { app, release } = await makeArtifact(`rel-${uniq()}`);
    const cached = spyOn(cache, "cached");
    spyOn(sourceMapDAO, "list").mockResolvedValue(Array.from({ length: 200 }, () => rows[0]!) as never);
    const find = spyOn(sourceMapDAO, "find");
    const payload = eventWith(frames, { release });
    await symbolicateFrames(app.id, payload);
    expect(find).toHaveBeenCalledTimes(1);
    expect(cached.mock.results).toHaveLength(1);
    expect(((await cached.mock.results[0]!.value) as { maps: unknown }).maps).toBeNull();
    expect(payload.exception.values[0].stacktrace.frames[0].filename).toBe("src/app.ts");
  });
});

describe("storeSourceMaps retires the cached maps", () => {
  it("forgets the app's tree after the rows commit, and not when an inactive app took none", async () => {
    const forget = spyOn(cache, "forget");
    const appId = crypto.randomUUID();
    await storeSourceMaps(appId, [{ release: "1", dist: null, filename: "a.js.map", debugId: null, body: "{}" }]);
    expect(forget.mock.calls).toEqual([[keys.sourceMaps(appId)]]);
    forget.mockClear();
    spyOn(sourceMapDAO, "create").mockResolvedValue([]);
    await storeSourceMaps(appId, [{ release: "2", dist: null, filename: "b.js.map", debugId: null, body: "{}" }]);
    expect(forget).not.toHaveBeenCalled();
  });
});

describe("loadSources", () => {
  const a = "a".repeat(64);
  const b = "b".repeat(64);
  const c = "c".repeat(64);
  const appId = "0190f5a0-0000-7000-8000-0000000000a1";
  const own = (checksum: string) => `sourcemaps/${appId}/${checksum}.sources`;

  it("merges blobs, skipping one missing from the store and one named in two blobs with different content, and reads only the app's own prefix, ignoring anything that is not a checksum", async () => {
    bodies.set(own(a), JSON.stringify({ "a.ts": "A" }));
    bodies.set(own(b), JSON.stringify({ "b.ts": "B" }));
    expect({ ...(await loadSources(appId, [a, b, c, a])) }).toEqual({ "a.ts": "A", "b.ts": "B" });
    bodies.set(own(a), JSON.stringify({ "same.ts": "S", "clash.ts": "one", "a.ts": "A" }));
    bodies.set(own(b), JSON.stringify({ "same.ts": "S", "clash.ts": "two", "b.ts": "B" }));
    expect({ ...(await loadSources(appId, [a, b])) }).toEqual({ "same.ts": "S", "a.ts": "A", "b.ts": "B" });
    bodies.clear();
    bodies.set(`sourcemaps/other/${a}.sources`, JSON.stringify({ "x.ts": "X" }));
    bodies.set(own(a), JSON.stringify({ "a.ts": "A" }));
    const loaded = await loadSources(appId, [a, "../other/" + a, "not-a-checksum", "A".repeat(64)]);
    expect({ ...loaded }).toEqual({ "a.ts": "A" });
    expect(reads.every((read) => read.includes(`sourcemaps/${appId}/`))).toBe(true);
  });

  it("skips an object larger than the remaining budget before buffering it, and never reads more than 25 MB in total", async () => {
    bodies.set(own(a), JSON.stringify({ "a.ts": "A" }));
    bodies.set(own(b), JSON.stringify({ "b.ts": "B" }));
    sizes.set(own(a), 26 * 2 ** 20);
    expect({ ...(await loadSources(appId, [a, b])) }).toEqual({ "b.ts": "B" });
    expect(reads).not.toContain(`text ${own(a)}`);
    sizes.clear();
    for (const checksum of [a, b, c]) bodies.set(own(checksum), JSON.stringify({ [`${checksum[0]}.ts`]: "x" }));
    sizes.set(own(a), 20 * 2 ** 20);
    sizes.set(own(b), 20 * 2 ** 20);
    expect(Object.keys(await loadSources(appId, [a, b, c])).sort()).toEqual(["a.ts", "c.ts"]);
  });

  it("keeps a source named __proto__ as plain data", async () => {
    bodies.set(own(a), '{"__proto__":"x","a.ts":"A"}');
    const loaded = await loadSources(appId, [a]);
    expect(Object.hasOwn(loaded, "__proto__")).toBe(true);
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });
});
