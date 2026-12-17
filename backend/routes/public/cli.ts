// The sentry-cli surface under `/api/0/organizations/:org/`: release calls
// only acknowledge a version (releases are derived from events), and the
// artifact-bundle upload stores chunks, then assembles them into source maps.

import { Elysia, status } from "elysia";
import { type as arktype } from "arktype";
import { unzipSync } from "fflate";
import { appSdkDAO } from "db/dao/apps";
import { cached, keys } from "../../cache";
import { objectStore } from "../../object-store";
import { mapsFromBundle, storeSourceMaps } from "../../source-maps";
import {
  ingestLimits,
  readBytesCapped,
  readIngestBody,
} from "../../ingest-limits";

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
  .resolve(async ({ request }) => {
    const raw =
      request.headers.get("Authorization")?.match(/^Bearer\s+(.+)$/i)?.[1] ??
      request.headers.get("X-Upload-Token");
    const tokenHash = raw && Bun.SHA256.hash(raw, "hex");
    const sdk =
      tokenHash &&
      (
        await cached(keys.apps.byToken(tokenHash), {
          sdk: () => appSdkDAO.findByTokenHash(tokenHash),
        })
      ).sdk;
    if (!sdk)
      return status(401, { error: "Unauthorized - Invalid upload token" });
    appSdkDAO
      .touchLastUsed(sdk.appId)
      .catch((error) =>
        console.warn("[Auth] Failed to record upload token use:", error),
      );
    return { appId: sdk.appId };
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
    // Absolute, as the JS `sentry` CLI parses it without a base; behind a
    // TLS-terminating proxy the forwarded scheme wins.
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
        await objectStore().write(
          `sourcemaps/chunks/${appId}/${part.name}`,
          bytes,
        );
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
        // SHA-1 checksums only: each names an object key.
        chunks: arktype(/^[0-9a-f]{40}$/).array(),
        "version?": "string",
        "dist?": "string",
      })(await readJson(request));
      if (body instanceof arktype.errors)
        return status(400, { error: body.summary });
      if (body.chunks.length * CHUNK_BYTES > REQUEST_BYTES)
        return assembleError(`Bundles are limited to ${REQUEST_BYTES} bytes`);

      // Chunks are kept until the bucket lifecycle expires them (a day):
      // the CLI calls assemble again after an "ok", and that call must
      // succeed too.
      const store = objectStore();
      const chunks = await Promise.all(
        body.chunks.map((sum) =>
          store
            .file(`sourcemaps/chunks/${appId}/${sum}`)
            .bytes()
            .catch((error) => {
              if (error?.code !== "NoSuchKey") throw error;
            }),
        ),
      );
      const missingChunks = [
        ...new Set(body.chunks.filter((_, index) => !chunks[index])),
      ];
      if (missingChunks.length) return { state: "not_found", missingChunks };

      const bundle = Buffer.concat(chunks as Uint8Array[]);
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
        body.version || null,
        body.dist || null,
      );
      if (typeof maps === "string") return assembleError(maps);
      await storeSourceMaps(appId, maps);
      return { state: "ok", missingChunks: [] };
    },
    { parse: "none" },
  );
