// Sentry-compatible surface for sentry-cli under `/api/0/organizations/:org/`:
// `releases new` / `releases finalize`, and the chunked artifact-bundle
// protocol of `sourcemaps upload`.
//
// Releases are derived from events, so the release calls only acknowledge
// the version; the CLI needs `version` and `dateCreated` back.
//
// The CLI asks for the chunk options, calls assemble to learn which chunks
// are missing, uploads those, then calls assemble again; an "ok" state ends
// the upload. The bundle is a zip; `mapsFromBundle` picks its source maps.

import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { unzipSync } from "fflate";
import { sourceMapDAO } from "db/dao/source-maps";
import { sourceMapChunkDAO } from "db/dao/source-maps/chunks";
import { sourceMapTokenDAO } from "db/dao/source-maps/tokens";
import { mapsFromBundle } from "../source-maps";
import {
  ingestLimits,
  readBytesCapped,
  readIngestBody,
} from "../ingest-limits";

const CHUNK_BYTES = 8 * 2 ** 20;
const REQUEST_BYTES = 4 * CHUNK_BYTES;

async function readJson(request: Request): Promise<unknown> {
  return Promise.try(
    JSON.parse,
    await readIngestBody(request, {
      maxBytes: ingestLimits().maxCliBytes,
      growsWhenLarge: false,
    }),
  ).catch(() => {
    throw status(400, { error: "Request body is not valid JSON" });
  });
}

// The assemble response; `error` makes the CLI fail with `detail`.
const assembleError = (detail: string) => ({
  state: "error",
  missingChunks: [],
  detail,
});

export const sourceMapUploadRoutes = new Elysia({
  prefix: "/0/organizations/:org",
})
  // The token is scoped to one app, so the organization in the path (and
  // the projects in the assemble body) carry no authority.
  // Tokens are stored hashed; only the bearer (SENTRY_AUTH_TOKEN) or
  // X-Upload-Token header is accepted.
  .resolve(async ({ request }) => {
    const raw =
      request.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1] ??
      request.headers.get("X-Upload-Token");
    const token =
      raw && (await sourceMapTokenDAO.findByHash(Bun.SHA256.hash(raw, "hex")));
    if (!token)
      return status(401, { error: "Unauthorized - Invalid upload token" });
    // Bookkeeping for the token widget; never fail an upload because the
    // usage timestamp could not be written.
    await sourceMapTokenDAO
      .touchLastUsed(token.id)
      .catch((error) =>
        console.warn("[Auth] Failed to record upload token use:", error),
      );
    return { appId: token.appId };
  })
  .post(
    "/releases/",
    async ({ request }) => {
      const body = arktype({ version: "string > 0" })(await readJson(request));
      return body instanceof arktype.errors
        ? status(400, { error: body.summary })
        : { version: body.version, dateCreated: new Date().toISOString() };
    },
    { parse: "none" },
  )
  .put(
    "/releases/:version/",
    ({ params: { version } }) => ({
      version,
      dateCreated: new Date().toISOString(),
    }),
    { parse: "none" },
  )
  .get("/chunk-upload/", ({ request }) => {
    // The chunks go back to this same URL. It must be absolute: the JS
    // `sentry` CLI behind the bundler plugins parses it without a base. Behind
    // a TLS-terminating proxy the request arrives as http, so the forwarded
    // scheme wins; it only shapes the URL returned to this same caller.
    const url = new URL(request.url);
    const scheme = request.headers.get("x-forwarded-proto");
    if (scheme === "http" || scheme === "https") url.protocol = scheme;
    return {
      url: `${url.origin}${url.pathname}`,
      chunkSize: CHUNK_BYTES,
      chunksPerRequest: 4,
      maxRequestSize: REQUEST_BYTES,
      concurrency: 4,
      hashAlgorithm: "sha1",
      compression: ["gzip"],
    };
  })
  .post(
    "/chunk-upload/",
    async ({ request, appId }) => {
      // Cap the actual bytes before the multipart parser buffers them.
      const form = await new Response(
        await readBytesCapped(request.body, REQUEST_BYTES),
        request,
      )
        .formData()
        .catch(() => undefined);
      if (!form)
        return status(400, { error: "The body is not multipart form data" });
      for (const [field, part] of form) {
        if (typeof part === "string" || !/^file(_gzip)?$/.test(field))
          return status(400, {
            error: "Chunks are uploaded as 'file' or 'file_gzip' parts",
          });
        // Capped on the inflated size: a small gzip part can expand without bound.
        const bytes = await readBytesCapped(
          field === "file_gzip"
            ? part.stream().pipeThrough(new DecompressionStream("gzip"))
            : part.stream(),
          CHUNK_BYTES,
        ).catch((e) => {
          throw Error.isError(e)
            ? status(400, { error: "Chunk is not valid gzip" })
            : e;
        });
        // The part is named by the checksum of its uncompressed bytes.
        if (Bun.SHA1.hash(bytes, "hex") !== part.name)
          return status(400, { error: "Chunk checksum mismatch" });
        await sourceMapChunkDAO.store(appId, part.name, bytes);
      }
      return status(200, "");
    },
    { parse: "none" },
  )
  .post(
    "/artifactbundle/assemble/",
    async ({ request, appId }) => {
      const body = arktype({
        checksum: "string",
        chunks: "string[]",
        "version?": "string",
        "dist?": "string",
      })(await readJson(request));
      if (body instanceof arktype.errors)
        return status(400, { error: body.summary });
      if (body.chunks.length * CHUNK_BYTES > REQUEST_BYTES)
        return assembleError(`Bundles are limited to ${REQUEST_BYTES} bytes`);

      await sourceMapChunkDAO.pruneStale();
      const stored = await sourceMapChunkDAO.load(appId, body.chunks);
      const missingChunks = [...new Set(body.chunks).difference(stored)];
      if (missingChunks.length) return { state: "not_found", missingChunks };

      // Chunks are kept until they age out: the CLI calls assemble again
      // after an "ok", and that call must succeed too.
      const bundle = Buffer.concat(body.chunks.map((sum) => stored.get(sum)!));
      if (Bun.SHA1.hash(bundle, "hex") !== body.checksum)
        return assembleError("Bundle checksum mismatch");

      let inflated = 0;
      const files = await Promise.try(unzipSync, bundle, {
        filter: (file) => {
          inflated += file.originalSize;
          if (file.originalSize > 10 * 2 ** 20 || inflated > 64 * 2 ** 20)
            throw new Error("Bundle is too large once inflated");
          return true;
        },
      }).catch((e: Error) => e);
      if (Error.isError(files))
        return assembleError(`Unreadable bundle: ${files.message}`);

      const maps = mapsFromBundle(
        files,
        appId,
        body.version || null,
        body.dist || null,
      );
      if (typeof maps === "string") return assembleError(maps);
      for (const map of maps) await sourceMapDAO.create(map);
      return { state: "ok", missingChunks: [] };
    },
    { parse: "none" },
  );
