import { status } from "elysia";

// Read at call time so a suite can set them per file without a restart. The
// byte caps are application-side: a reverse proxy cannot see the decompressed
// size of a gzip body.
interface IngestLimits {
  maxEnvelopeBytes: number;
  maxDecompressedBytes: number;
  maxLargeEnvelopeBytes: number;
  maxOtlpBytes: number;
  maxCliBytes: number;
  maxEnvelopeItems: number;
  maxReplayItems: number;
  maxOtlpSpans: number;
}

function numberEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

const MIB = 1024 * 1024;

export function ingestLimits(): IngestLimits {
  return {
    maxEnvelopeBytes: numberEnv("INGEST_MAX_ENVELOPE_BYTES", MIB),
    maxDecompressedBytes: numberEnv("INGEST_MAX_DECOMPRESSED_BYTES", 4 * MIB),
    maxLargeEnvelopeBytes: numberEnv(
      "INGEST_MAX_LARGE_ENVELOPE_BYTES",
      20 * MIB,
    ),
    maxOtlpBytes: numberEnv("INGEST_MAX_OTLP_BYTES", 4 * MIB),
    maxCliBytes: numberEnv("INGEST_MAX_CLI_BYTES", MIB),
    maxEnvelopeItems: numberEnv("INGEST_MAX_ENVELOPE_ITEMS", 100),
    maxReplayItems: numberEnv("INGEST_MAX_REPLAY_ITEMS", 500),
    maxOtlpSpans: numberEnv("INGEST_MAX_OTLP_SPANS", 1000),
  };
}

/**
 * The stream's bytes, read with a hard cap. With `growsWhenLarge`, an item
 * header that declares an attachment or a replay lifts the cap for the rest
 * of the body: the header precedes its payload, so it lifts in time.
 */
export async function readBytesCapped(
  stream: AsyncIterable<Uint8Array> | null,
  maxBytes: number,
  growsWhenLarge = false,
): Promise<Buffer<ArrayBuffer>> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  let limit = maxBytes;
  let tail = Buffer.alloc(0);
  for await (const chunk of stream ?? []) {
    if (growsWhenLarge) {
      const haystack = Buffer.concat([tail, chunk]);
      if (['"replay_recording"', '"attachment"'].some((marker) => haystack.includes(marker)))
        limit = Math.max(maxBytes, ingestLimits().maxLargeEnvelopeBytes);
      tail = haystack.subarray(-64);
    }
    total += chunk.byteLength;
    if (total > limit)
      throw status(413, { error: `Request body exceeds the ${limit} byte limit` });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

interface ReadIngestBodyOptions {
  maxBytes?: number;
  growsWhenLarge?: boolean;
}

/**
 * The request body, read with a hard cap. The gzip path is capped on the
 * decompressed size, which is what costs us memory. A caller's `maxBytes`
 * applies to both paths; without one, envelopes get the default envelope
 * cap, or the larger decompressed cap when gzipped.
 */
export function readIngestBytes(
  request: Request,
  { maxBytes, growsWhenLarge = false }: ReadIngestBodyOptions = {},
) {
  const limits = ingestLimits();
  const gzip = request.headers.get("content-encoding") === "gzip";
  return readBytesCapped(
    (gzip
      ? request.body?.pipeThrough(new DecompressionStream("gzip"))
      : request.body) ?? null,
    maxBytes ?? (gzip ? limits.maxDecompressedBytes : limits.maxEnvelopeBytes),
    growsWhenLarge && !gzip,
  );
}

export async function readIngestBody(
  request: Request,
  options?: ReadIngestBodyOptions,
) {
  return new TextDecoder().decode(await readIngestBytes(request, options));
}

/** The body parsed as JSON, or `null` when it is not JSON. */
export async function readIngestJson(
  request: Request,
  options?: ReadIngestBodyOptions,
): Promise<unknown> {
  return Promise.try(JSON.parse, await readIngestBody(request, options)).catch(
    () => null,
  );
}

export function assertItemCount(
  itemCount: number,
  what: string,
  maxItems?: number,
): void {
  const limit = maxItems ?? ingestLimits().maxEnvelopeItems;
  if (itemCount > limit) {
    throw status(413, {
      error: `${what} carries more than ${limit} items`,
    });
  }
}
