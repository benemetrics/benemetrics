/**
 * The chunked artifact-bundle upload that `sentry-cli sourcemaps upload`
 * speaks (`/api/0/organizations/:org/...`), over an in-memory object store
 * and a stubbed token lookup: release acknowledgement, chunk options, chunk
 * upload, assemble, the body and inflation caps, and upload-token auth. The
 * real CLI runs against it in e2e/80.
 */
import {
  beforeEach, describe, it, expect,
  spyOn, mock,
} from "bun:test";
import { strToU8, zipSync } from "fflate";
import { appSdkDAO } from "db/dao/apps";
import { sourceMapDAO } from "db/dao/source-maps";
import * as objectStoreModule from "../object-store";
import { ingest } from "../ingest";

const appId = "0190f5a0-0000-7000-8000-00000000000a";
const token = "smt_unit-token";
const BASE = "http://unit/api/0/organizations/o";
const MAP = {
  version: 3,
  sources: ["app.ts"],
  sourcesContent: ["secret"],
  mappings: "AAAA",
};

type Created = Parameters<typeof sourceMapDAO.create>[1][number];
let objects: Map<string, Uint8Array>;
let created: Created[];
let touchLastUsed: ReturnType<typeof spyOn>;

beforeEach(() => {
  objects = new Map();
  created = [];
  const missing = () =>
    Object.assign(new Error("missing"), { code: "NoSuchKey" });
  spyOn(objectStoreModule, "objectStore").mockReturnValue({
    write: async (key: string, body: string | Uint8Array) =>
      void objects.set(
        key,
        typeof body === "string" ? strToU8(body) : new Uint8Array(body),
      ),
    delete: async (key: string) => void objects.delete(key),
    file: (key: string) => ({
      bytes: async () => objects.get(key) ?? Promise.reject(missing()),
      text: async () =>
        new TextDecoder().decode(
          objects.get(key) ?? (await Promise.reject(missing())),
        ),
      exists: async () => objects.has(key),
    }),
  } as never);
  spyOn(appSdkDAO, "findByTokenHash").mockImplementation(async (hash) =>
    hash === Bun.SHA256.hash(token, "hex") ? { appId } : undefined,
  );
  touchLastUsed = spyOn(appSdkDAO, "touchLastUsed").mockResolvedValue(
    undefined as never,
  );
  spyOn(sourceMapDAO, "create").mockImplementation((async (
    _appId: string,
    maps: Created[],
  ) => {
    created.push(...maps);
    return maps.map(() => ({ id: crypto.randomUUID() }));
  }) as never);
});

const sha1 = (bytes: Uint8Array) =>
  new Bun.CryptoHasher("sha1").update(bytes).digest("hex");

function cli(
  method: string,
  path: string,
  init: { headers?: Record<string, string>; body?: BodyInit } = {},
) {
  return ingest.handle(
    new Request(`${BASE}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...init.headers },
      body: init.body,
    }),
  );
}

// A bundle shaped like the one sentry-cli builds (captured from 3.8.2).
function bundle(
  maps: Record<string, unknown> = { "~/static/app.js.map": MAP },
): Uint8Array<ArrayBuffer> {
  const files: Record<string, Uint8Array> = {};
  const manifest: Record<string, { type: string; url: string }> = {};
  for (const [url, map] of Object.entries(maps)) {
    const path = `files/_/_/${url.slice(2)}`;
    files[path] = strToU8(typeof map === "string" ? map : JSON.stringify(map));
    manifest[path] = { type: "source_map", url };
  }
  files["files/_/_/static/app.js"] = strToU8("function a(){}");
  manifest["files/_/_/static/app.js"] = {
    type: "minified_source",
    url: "~/static/app.js",
  };
  files["manifest.json"] = strToU8(
    JSON.stringify({ files: manifest, org: "o" }),
  );
  return zipSync(files) as Uint8Array<ArrayBuffer>;
}

/** A bundle of one map and the file that references it by a header. */
function referenced(
  map: { path: string; url: string },
  source: { path: string; url: string; headers: Record<string, string> },
) {
  return zipSync({
    [map.path]: strToU8(JSON.stringify(MAP)),
    [source.path]: strToU8("a()"),
    "manifest.json": strToU8(
      JSON.stringify({
        files: {
          [map.path]: { type: "source_map", url: map.url },
          [source.path]: {
            type: "minified_source",
            url: source.url,
            headers: source.headers,
          },
        },
      }),
    ),
  }) as Uint8Array<ArrayBuffer>;
}

function uploadChunks(
  chunks: Array<Uint8Array<ArrayBuffer>>,
  { gzip = true, name }: { gzip?: boolean; name?: string } = {},
) {
  const form = new FormData();
  for (const chunk of chunks)
    form.append(
      gzip ? "file_gzip" : "file",
      new Blob([gzip ? Bun.gzipSync(chunk) : chunk]),
      name ?? sha1(chunk),
    );
  return cli("POST", "/chunk-upload/", { body: form });
}

async function assemble(body: Record<string, unknown>) {
  const response = await cli("POST", "/artifactbundle/assemble/", {
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as {
    state: string;
    missingChunks: string[];
    detail?: string;
  };
}

// The CLI's flow: assemble, upload what is missing, assemble again.
async function upload(
  zip: Uint8Array<ArrayBuffer>,
  extra: Record<string, unknown> = {},
) {
  const half = Math.ceil(zip.length / 2);
  const chunks = [zip.slice(0, half), zip.slice(half)];
  const body = { checksum: sha1(zip), chunks: chunks.map(sha1), ...extra };
  const first = await assemble(body);
  if (first.state !== "not_found") return first;
  expect((await uploadChunks(chunks)).status).toBe(200);
  return assemble(body);
}

describe("releases", () => {
  it("acknowledges `releases new` and `releases finalize` without storing them, rejects a release without a version (400), and advertises sha1, gzip and its own path, in the forwarded scheme", async () => {
    {
      const json = { "content-type": "application/json" };
      const created = await cli("POST", "/releases/", {
        headers: json,
        body: JSON.stringify({ version: "1.0", projects: ["p"] }),
      });
      expect(await created.json()).toMatchObject({
        version: "1.0",
        dateCreated: expect.any(String),
      });
      const finalized = await cli("PUT", "/releases/1.0/", {
        headers: json,
        body: JSON.stringify({ dateReleased: new Date().toISOString() }),
      });
      expect(await finalized.json()).toMatchObject({ version: "1.0" });
    }
    {
      mock.clearAllMocks();
      for (const body of ["not json", "null", "{}", '{"version":""}'])
        expect((await cli("POST", "/releases/", { body })).status).toBe(400);
    }
    {
      mock.clearAllMocks();
      expect(await (await cli("GET", "/chunk-upload/")).json()).toMatchObject({
        url: `${BASE}/chunk-upload/`,
        hashAlgorithm: "sha1",
        compression: ["gzip"],
      });
      const proxied = await cli("GET", "/chunk-upload/", {
        headers: { "X-Forwarded-Proto": "https" },
      });
      expect(((await proxied.json()) as { url: string }).url).toBe(
        `${BASE.replace(/^http:/, "https:")}/chunk-upload/`,
      );
    }
  });
});

describe("chunk-upload options", () => {
});

describe("assemble", () => {
  it("asks for missing chunks, then stores the bundle's maps without sources", async () => {
    const zip = bundle();
    const chunks = [zip.slice(0, 100), zip.slice(100)];
    const body = {
      checksum: sha1(zip),
      chunks: chunks.map(sha1),
      version: "1.0",
      dist: "web",
    };

    expect(await assemble(body)).toEqual({
      state: "not_found",
      missingChunks: body.chunks,
    });
    expect((await uploadChunks(chunks)).status).toBe(200);
    expect(await assemble(body)).toEqual({ state: "ok", missingChunks: [] });
    // The CLI polls once more after "ok"; the chunks are still there.
    expect((await assemble(body)).state).toBe("ok");

    expect(created[0]).toMatchObject({
      filename: "~/static/app.js.map",
      release: "1.0",
      dist: "web",
      debugId: null,
    });
    const { sourcesContent: _, ...withoutSources } = MAP;
    expect(
      new TextDecoder().decode(
        objects.get(`sourcemaps/${appId}/${created[0]!.checksum}`),
      ),
    ).toBe(JSON.stringify(withoutSources));
    expect(objects.has(`sourcemaps/chunks/${appId}/${body.chunks[0]}`)).toBe(
      true,
    );
    const blob = JSON.stringify({ "app.ts": "secret" });
    const sourcesChecksum = Bun.SHA256.hash(blob, "hex");
    expect(created[0]).toMatchObject({ sourcesChecksum });
    expect(
      new TextDecoder().decode(objects.get(`sourcemaps/${appId}/${sourcesChecksum}.sources`)),
    ).toBe(blob);
  });

  it("stores a map under the name of the file that references it, in any header case", async () => {
    for (const header of ["sourcemap", "Sourcemap"]) {
      created = [];
      const zip = referenced(
        { path: "files/_/_/maps/app.map", url: "~/maps/app.map" },
        {
          path: "files/_/_/static/app.js",
          url: "~/static/app.js",
          headers: { [header]: "../maps/app.map" },
        },
      );
      expect((await upload(zip, { version: "1" })).state).toBe("ok");
      expect(created).toMatchObject([{ filename: "~/static/app.js.map" }]);
    }
  });

  it("keeps a map's own name when the reference and the map URL do not parse", async () => {
    const zip = referenced(
      { path: "files/x.map", url: "::x.map" },
      { path: "files/x.js", url: "::", headers: { sourcemap: "x.map" } },
    );
    expect((await upload(zip, { version: "1" })).state).toBe("ok");
    expect(created).toMatchObject([{ filename: "::x.map" }]);
  });

  it("stores a plugin build by debug ID without a release, and accepts uncompressed chunks", async () => {
    {
      // Shaped like the bundle @sentry/esbuild-plugin 11 sends (captured).
      const debugId = crypto.randomUUID();
      const zip = zipSync({
        [`_/_/${debugId}-0.js.map`]: strToU8(JSON.stringify(MAP)),
        [`_/_/${debugId}-0.js`]: strToU8("a()"),
        "manifest.json": strToU8(
          JSON.stringify({
            files: {
              [`_/_/${debugId}-0.js`]: {
                url: `~/${debugId}-0.js`,
                type: "minified_source",
                headers: {
                  "debug-id": debugId,
                  Sourcemap: `${debugId}-0.js.map`,
                },
              },
              [`_/_/${debugId}-0.js.map`]: {
                url: `~/${debugId}-0.js.map`,
                type: "source_map",
                headers: { "debug-id": debugId.toUpperCase() },
              },
            },
          }),
        ),
      }) as Uint8Array<ArrayBuffer>;
      expect((await upload(zip)).state).toBe("ok");
      expect(created).toMatchObject([{ debugId, release: null }]);
    }
    {
      mock.clearAllMocks();
      const zip = bundle();
      expect((await uploadChunks([zip], { gzip: false })).status).toBe(200);
      expect(
        (
          await assemble({
            checksum: sha1(zip),
            chunks: [sha1(zip)],
            version: "1",
          })
        ).state,
      ).toBe("ok");
    }
  });

  it("answers an error for a bundle it cannot store, refuses one holding a file over 10 MiB once inflated, and stores nothing for a null manifest or manifest entry", async () => {
    {
      const zip = bundle();
      expect((await uploadChunks([zip])).status).toBe(200);
      for (const [result, detail] of [
        [await upload(bundle()), "release is required"],
        [
          await assemble({
            checksum: "0".repeat(40),
            chunks: [sha1(zip)],
            version: "1",
          }),
          "Bundle checksum mismatch",
        ],
        [
          await upload(
            bundle({ "~/good.js.map": MAP, "~/bad.js.map": { version: 2 } }),
            { version: "1" },
          ),
          "Invalid source map",
        ],
        [
          await upload(strToU8("not a zip") as Uint8Array<ArrayBuffer>, {
            version: "1",
          }),
          "Unreadable bundle",
        ],
        [
          await assemble({
            checksum: "0".repeat(40),
            chunks: Array.from({ length: 5 }, (_, i) => String(i).repeat(40)),
            version: "1",
          }),
          "Bundles are limited to",
        ],
      ] as const) {
        expect(result.state).toBe("error");
        expect(result.detail).toContain(detail);
      }
      expect(created).toEqual([]);
    }
    {
      mock.clearAllMocks();
      created.length = 0;
      const result = await upload(
        zipSync({
          "manifest.json": strToU8(JSON.stringify({ files: {} })),
          "big.js": new Uint8Array(11 * 2 ** 20),
        }) as Uint8Array<ArrayBuffer>,
        { version: "1" },
      );
      expect(result.state).toBe("error");
      expect(result.detail).toContain("too large");
      expect(created).toEqual([]);
    }
    {
      mock.clearAllMocks();
      for (const manifest of [null, { files: { "a.js.map": null } }]) {
        const zip = zipSync({
          "manifest.json": strToU8(JSON.stringify(manifest)),
        }) as Uint8Array<ArrayBuffer>;
        expect((await upload(zip, { version: "1" })).state).toBe("ok");
      }
      expect(created).toEqual([]);
    }
  });

  it("rejects a malformed body, a chunk whose name is not its checksum, a body not multipart and a part not gzip (400), and caps a chunk on its inflated size, the request body and a gzipped assemble body (413)", async () => {
    {
      for (const body of [
        "not json",
        JSON.stringify({ chunks: "x" }),
        // A chunk name that is not a SHA-1 would name another key.
        JSON.stringify({ checksum: "x", chunks: ["../../x"] }),
      ])
        expect(
          (
            await cli("POST", "/artifactbundle/assemble/", {
              headers: { "content-type": "application/json" },
              body,
            })
          ).status,
        ).toBe(400);
    }
    {
      mock.clearAllMocks();
      const corrupt = new FormData();
      corrupt.append("file_gzip", new Blob(["not gzip"]), "0".repeat(40));
      for (const response of [
        await uploadChunks([strToU8("chunk") as Uint8Array<ArrayBuffer>], {
          name: "0".repeat(40),
        }),
        await cli("POST", "/chunk-upload/", {
          headers: { "content-type": "multipart/form-data; boundary=x" },
          body: "garbage",
        }),
        await cli("POST", "/chunk-upload/"),
        await cli("POST", "/chunk-upload/", { body: corrupt }),
      ])
        expect(response.status).toBe(400);
      expect(objects.size).toBe(0);
    }
    {
      mock.clearAllMocks();
      // A few KB compressed, 9 MB once inflated.
      expect((await uploadChunks([new Uint8Array(9 * 1024 * 1024)])).status).toBe(
        413,
      );
      expect(
        (
          await cli("POST", "/chunk-upload/", {
            headers: { "content-type": "application/octet-stream" },
            body: new Uint8Array(33 * 1024 * 1024),
          })
        ).status,
      ).toBe(413);
      expect(
        (
          await cli("POST", "/artifactbundle/assemble/", {
            headers: {
              "content-type": "application/json",
              "content-encoding": "gzip",
            },
            body: Bun.gzipSync(
              JSON.stringify({
                checksum: "x".repeat(2 * 1024 * 1024),
                chunks: [],
              }),
            ),
          })
        ).status,
      ).toBe(413);
    }
  });
});

describe("chunk upload", () => {
});

describe("upload-token authentication", () => {
  it("accepts the Bearer (any case) and X-Upload-Token headers, recording the use, and rejects missing and unknown tokens (401)", async () => {
    {
      for (const headers of <Record<string, string>[]>[
        { Authorization: `bearer ${token}` },
        { Authorization: "", "X-Upload-Token": token },
      ])
        expect((await cli("GET", "/chunk-upload/", { headers })).status).toBe(
          200,
        );
      expect(touchLastUsed).toHaveBeenCalledWith(appId);
    }
    {
      mock.clearAllMocks();
      for (const headers of <Record<string, string>[]>[
        { Authorization: "" },
        { Authorization: "Bearer not-a-token" },
        { Authorization: "", "X-Upload-Token": "not-a-token" },
      ])
        expect((await cli("GET", "/chunk-upload/", { headers })).status).toBe(
          401,
        );
      expect(touchLastUsed).not.toHaveBeenCalled();
    }
  });
});
