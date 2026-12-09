/**
 * API Test: the chunked artifact-bundle upload that `sentry-cli sourcemaps
 * upload` speaks (`/api/0/organizations/:org/...`): release
 * acknowledgement, chunk options, chunk upload, assemble, body and
 * inflation caps, and upload-token auth. The real
 * CLI runs against it in e2e/80.
 *
 * Runs in-process through `app.handle` (no listener, no port).
 */

import { describe, it, expect, beforeAll } from "bun:test";
import { strToU8, zipSync } from "fflate";
import { sourceMapDAO } from "db/dao/source-maps";
import { objectStore } from "../object-store";
import {
  handleFetch as fetch,
  TEST_ORIGIN,
  makeApiRequest,
  uniq,
  json,
} from "./test-helpers";
const admin = makeApiRequest(() => TEST_ORIGIN);

const BASE = `${TEST_ORIGIN}/api/0/organizations/o`;
const MAP = {
  version: 3,
  sources: ["app.ts"],
  sourcesContent: ["secret"],
  mappings: "AAAA",
};

let projectId = "";
let appId = "";
let token = "";

const sha1 = (bytes: Uint8Array) =>
  new Bun.CryptoHasher("sha1").update(bytes).digest("hex");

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

function uploadChunks(
  chunks: Array<Uint8Array<ArrayBuffer>>,
  { gzip = true, name }: { gzip?: boolean; name?: string } = {},
) {
  const form = new FormData();
  for (const chunk of chunks) {
    form.append(
      gzip ? "file_gzip" : "file",
      new Blob([gzip ? Bun.gzipSync(chunk) : chunk]),
      name ?? sha1(chunk),
    );
  }
  return fetch(`${BASE}/chunk-upload/`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
}

async function assemble(body: Record<string, unknown>) {
  const response = await fetch(`${BASE}/artifactbundle/assemble/`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(200);
  return json<{ state: string; missingChunks: string[]; detail?: string }>(
    response,
  );
}

// The CLI's flow: assemble, upload what is missing, assemble again.
async function upload(
  zip: Uint8Array<ArrayBuffer>,
  extra: Record<string, unknown> = {},
) {
  const half = Math.ceil(zip.length / 2);
  const chunks = [zip.slice(0, half), zip.slice(half)];
  const body = {
    checksum: sha1(zip),
    chunks: chunks.map(sha1),
    projects: ["p"],
    ...extra,
  };
  const first = await assemble(body);
  if (first.state === "not_found") {
    expect((await uploadChunks(chunks)).status).toBe(200);
    return assemble(body);
  }
  return first;
}

beforeAll(async () => {
  projectId = (
    await json<{ id: string }>(
      await admin("POST", "/api/projects", {
        name: `Source Map Upload ${uniq()}`,
      }),
    )
  ).id;
  appId = (
    await json<{ id: string }>(
      await admin("POST", `/api/projects/${projectId}/apps`, {
        name: "web",
        platform: "frontend",
      }),
    )
  ).id;
  token = (
    await json<{ token: string }>(
      await admin("POST", `/api/apps/${appId}/source-map-token/rotate`),
    )
  ).token;
});

describe("releases", () => {
  const request = (method: string, path: string, body?: string) =>
    fetch(`${BASE}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body,
    });

  it("acknowledges `releases new` and `releases finalize` without storing them", async () => {
    const version = `rel-${uniq()}`;
    const created = await request(
      "POST",
      "/releases/",
      JSON.stringify({ version, projects: ["p"] }),
    );
    expect(created.status).toBe(200);
    expect(await created.json()).toMatchObject({
      version,
      dateCreated: expect.any(String),
    });

    const finalized = await request(
      "PUT",
      `/releases/${version}/`,
      JSON.stringify({ dateReleased: new Date().toISOString() }),
    );
    expect(finalized.status).toBe(200);
    expect(await finalized.json()).toMatchObject({ version });

    // Releases are derived from events: nothing lists until one arrives.
    const releases = await json<Array<{ version: string }>>(
      await admin("GET", `/api/apps/${appId}/releases?limit=100`),
    );
    expect(releases.some((release) => release.version === version)).toBe(false);
  });

  it("rejects a release without a version (400)", async () => {
    for (const body of [
      "not json",
      "null",
      JSON.stringify({}),
      JSON.stringify({ version: "" }),
    ]) {
      expect((await request("POST", "/releases/", body)).status).toBe(400);
    }
  });
});

describe("chunk-upload options", () => {
  it("advertises sha1, gzip and its own path for the chunks", async () => {
    const response = await fetch(`${BASE}/chunk-upload/`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      url: `${TEST_ORIGIN}/api/0/organizations/o/chunk-upload/`,
      hashAlgorithm: "sha1",
      compression: ["gzip"],
    });
  });

  it("uses the forwarded scheme behind a TLS-terminating proxy", async () => {
    const response = await fetch(`${BASE}/chunk-upload/`, {
      headers: {
        Authorization: `Bearer ${token}`,
        "X-Forwarded-Proto": "https",
      },
    });
    const { url } = (await response.json()) as { url: string };
    expect(url).toBe(
      `${TEST_ORIGIN.replace(/^http:/, "https:")}/api/0/organizations/o/chunk-upload/`,
    );
  });
});

describe("assemble", () => {
  it("asks for missing chunks, then stores the bundle's maps without sources", async () => {
    const release = `rel-${uniq()}`;
    const zip = bundle();
    const chunks = [zip.slice(0, 100), zip.slice(100)];
    const body = {
      checksum: sha1(zip),
      chunks: chunks.map(sha1),
      version: release,
      dist: "web",
    };

    expect(await assemble(body)).toEqual({
      state: "not_found",
      missingChunks: body.chunks,
    });
    expect((await uploadChunks(chunks)).status).toBe(200);
    expect(await assemble(body)).toEqual({ state: "ok", missingChunks: [] });
    // The CLI polls once more after "ok"; that must succeed too.
    expect((await assemble(body)).state).toBe("ok");

    const stored = await sourceMapDAO.find(appId, release, [], ["app.js"]);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      filename: "~/static/app.js.map",
      dist: "web",
    });
    const { sourcesContent: _, ...withoutSources } = MAP;
    expect(
      await objectStore()
        .file(`sourcemaps/${appId}/${stored[0]!.checksum}`)
        .text(),
    ).toBe(JSON.stringify(withoutSources));
    expect(
      await objectStore()
        .file(`sourcemaps/chunks/${appId}/${body.chunks[0]}`)
        .exists(),
    ).toBe(true);
  });

  it("stores a map under the name of the file that references it", async () => {
    const release = `rel-${uniq()}`;
    const zip = zipSync({
      "files/_/_/maps/app.map": strToU8(JSON.stringify(MAP)),
      "files/_/_/static/app.js": strToU8("a()"),
      "manifest.json": strToU8(
        JSON.stringify({
          files: {
            "files/_/_/maps/app.map": {
              type: "source_map",
              url: "~/maps/app.map",
            },
            "files/_/_/static/app.js": {
              type: "minified_source",
              url: "~/static/app.js",
              headers: { sourcemap: "../maps/app.map" },
            },
          },
        }),
      ),
    }) as Uint8Array<ArrayBuffer>;
    expect((await upload(zip, { version: release })).state).toBe("ok");
    expect(await sourceMapDAO.find(appId, release, [], ["app.js"])).toMatchObject([
      { filename: "~/static/app.js.map" },
    ]);
  });

  it("stores a plugin build by debug ID without a release", async () => {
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
    expect(await sourceMapDAO.find(appId, "", [debugId], [])).toHaveLength(1);
  });

  it("matches the Sourcemap header in any case", async () => {
    const release = `rel-${uniq()}`;
    const zip = zipSync({
      "files/_/_/maps/app.map": strToU8(JSON.stringify(MAP)),
      "files/_/_/static/app.js": strToU8("a()"),
      "manifest.json": strToU8(
        JSON.stringify({
          files: {
            "files/_/_/maps/app.map": {
              type: "source_map",
              url: "~/maps/app.map",
            },
            "files/_/_/static/app.js": {
              type: "minified_source",
              url: "~/static/app.js",
              headers: { Sourcemap: "../maps/app.map" },
            },
          },
        }),
      ),
    }) as Uint8Array<ArrayBuffer>;
    expect((await upload(zip, { version: release })).state).toBe("ok");
    expect(await sourceMapDAO.find(appId, release, [], ["app.js"])).toMatchObject([
      { filename: "~/static/app.js.map" },
    ]);
  });

  it("keeps a map's own name when the reference and the map URL do not parse", async () => {
    const release = `rel-${uniq()}`;
    const zip = zipSync({
      "files/x.map": strToU8(JSON.stringify(MAP)),
      "files/x.js": strToU8("a()"),
      "manifest.json": strToU8(
        JSON.stringify({
          files: {
            "files/x.map": { type: "source_map", url: "::x.map" },
            "files/x.js": {
              type: "minified_source",
              url: "::",
              headers: { sourcemap: "x.map" },
            },
          },
        }),
      ),
    }) as Uint8Array<ArrayBuffer>;
    expect((await upload(zip, { version: release })).state).toBe("ok");
    expect(await sourceMapDAO.find(appId, release, [], ["::x"])).toMatchObject([
      { filename: "::x.map" },
    ]);
  });

  it("accepts uncompressed chunks", async () => {
    const zip = bundle();
    expect((await uploadChunks([zip], { gzip: false })).status).toBe(200);
    expect(
      (
        await assemble({
          checksum: sha1(zip),
          chunks: [sha1(zip)],
          version: `rel-${uniq()}`,
        })
      ).state,
    ).toBe("ok");
  });

  it("requires a release for maps without debug IDs", async () => {
    const result = await upload(bundle());
    expect(result.state).toBe("error");
    expect(result.detail).toContain("release is required");
  });

  it("rejects a bundle whose checksum does not match its chunks", async () => {
    const zip = bundle();
    expect((await uploadChunks([zip])).status).toBe(200);
    const result = await assemble({
      checksum: "0".repeat(40),
      chunks: [sha1(zip)],
      version: "1",
    });
    expect(result).toMatchObject({
      state: "error",
      detail: "Bundle checksum mismatch",
    });
  });

  it("stores nothing when any map in the bundle is invalid", async () => {
    const release = `rel-${uniq()}`;
    const result = await upload(
      bundle({ "~/good.js.map": MAP, "~/bad.js.map": { version: 2 } }),
      { version: release },
    );
    expect(result.state).toBe("error");
    expect(result.detail).toContain("Invalid source map");
    expect(
      await sourceMapDAO.find(appId, release, [], ["good.js", "bad.js"]),
    ).toHaveLength(0);
  });

  it("rejects something that is not a zip", async () => {
    const result = await upload(
      strToU8("not a zip") as Uint8Array<ArrayBuffer>,
      {
        version: "1",
      },
    );
    expect(result.state).toBe("error");
  });

  it("stores nothing for a null manifest or manifest entry", async () => {
    for (const manifest of [null, { files: { "a.js.map": null } }]) {
      const zip = zipSync({
        "manifest.json": strToU8(JSON.stringify(manifest)),
      }) as Uint8Array<ArrayBuffer>;
      const release = `rel-${uniq()}`;
      expect((await upload(zip, { version: release })).state).toBe("ok");
      expect(await sourceMapDAO.find(appId, release, [], ["a.js"])).toEqual([]);
    }
  });

  it("rejects a malformed body (400)", async () => {
    for (const body of [
      "not json",
      JSON.stringify({ chunks: "x" }),
      // A chunk name that is not a SHA-1 would name another key.
      JSON.stringify({ checksum: "x", chunks: ["../../x"] }),
    ]) {
      const response = await fetch(`${BASE}/artifactbundle/assemble/`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body,
      });
      expect(response.status).toBe(400);
    }
  });

  it("rejects more chunks than a bundle may have", async () => {
    const result = await assemble({
      checksum: "0".repeat(40),
      chunks: Array.from({ length: 5 }, (_, index) => String(index).repeat(40)),
      version: "1",
    });
    expect(result.state).toBe("error");
    expect(result.detail).toStartWith("Bundles are limited to");
  });
});

describe("chunk upload", () => {
  it("rejects a chunk whose name is not its checksum (400)", async () => {
    const chunk = strToU8("chunk") as Uint8Array<ArrayBuffer>;
    expect((await uploadChunks([chunk], { name: "0".repeat(40) })).status).toBe(
      400,
    );
  });

  it("rejects a body that is not multipart, and a part that is not gzip (400)", async () => {
    const url = `${BASE}/chunk-upload/`;
    const headers = { Authorization: `Bearer ${token}` };
    const corrupt = new FormData();
    corrupt.append("file_gzip", new Blob(["not gzip"]), "0".repeat(40));
    for (const init of [
      {
        headers: {
          ...headers,
          "content-type": "multipart/form-data; boundary=x",
        },
        body: "garbage",
      },
      { headers },
      { headers, body: corrupt },
    ]) {
      expect((await fetch(url, { method: "POST", ...init })).status).toBe(400);
    }
  });

  it("caps a gzip chunk on its inflated size (413)", async () => {
    // A few KB compressed, 9 MB once inflated.
    expect((await uploadChunks([new Uint8Array(9 * 1024 * 1024)])).status).toBe(
      413,
    );
  });

  it("caps the request body (413)", async () => {
    const response = await fetch(`${BASE}/chunk-upload/`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "content-type": "application/octet-stream",
      },
      body: new Uint8Array(33 * 1024 * 1024),
    });
    expect(response.status).toBe(413);
  });

  it("caps a gzipped assemble body on its decompressed size (413)", async () => {
    const response = await fetch(`${BASE}/artifactbundle/assemble/`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "content-encoding": "gzip",
      },
      body: Bun.gzipSync(
        JSON.stringify({ checksum: "x".repeat(2 * 1024 * 1024), chunks: [] }),
      ),
    });
    expect(response.status).toBe(413);
  });
});

describe("Upload-token authentication", () => {
  it("accepts the Bearer and X-Upload-Token headers", async () => {
    const headerSets: Array<Record<string, string>> = [
      { Authorization: `Bearer ${token}` },
      { "X-Upload-Token": token },
      // The scheme is case-insensitive.
      { Authorization: `bearer ${token}` },
    ];
    for (const headers of headerSets) {
      expect((await fetch(`${BASE}/chunk-upload/`, { headers })).status).toBe(
        200,
      );
    }
  });

  it("rejects missing and invalid tokens (401)", async () => {
    for (const headers of [
      {},
      { Authorization: "Bearer not-a-token" },
      { "X-Upload-Token": "not-a-token" },
    ] as Array<Record<string, string>>) {
      expect((await fetch(`${BASE}/chunk-upload/`, { headers })).status).toBe(
        401,
      );
    }
  });

  it("stops accepting the old token once it is rotated", async () => {
    const old = token;
    token = (
      await json<{ token: string }>(
        await admin("POST", `/api/apps/${appId}/source-map-token/rotate`),
      )
    ).token;
    const status = async (value: string) =>
      (
        await fetch(`${BASE}/chunk-upload/`, {
          headers: { Authorization: `Bearer ${value}` },
        })
      ).status;
    expect(await status(old)).toBe(401);
    expect(await status(token)).toBe(200);
  });
});
