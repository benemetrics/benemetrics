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

async function readCapped(
  stream: ReadableStream<Uint8Array> | null,
  maxBytes: number,
  what: string,
  growsWhenLarge: boolean,
): Promise<string> {
  if (!stream) return "";
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let total = 0;
  let limit = maxBytes;
  let large = false;
  let tail = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    const text = decoder.decode(value, { stream: true });
    chunks.push(text);
    if (growsWhenLarge && !large) {
      // The item headers are peeked as the body is consumed: a declared
      // attachment/replay item lifts the cap for the rest of the body. The
      // header precedes its payload, so the cap lifts in time.
      const haystack = tail + text;
      if (
        ['"replay_recording"', '"attachment"'].some((marker) =>
          haystack.includes(marker),
        )
      ) {
        large = true;
        limit = ingestLimits().maxLargeEnvelopeBytes;
      }
      tail = haystack.slice(-64);
    }
    if (total > limit) {
      await reader.cancel().catch(() => {});
      throw status(413, {
        error: `${what} exceeds the ${limit} byte limit`,
      });
    }
  }
  chunks.push(decoder.decode());
  return chunks.join("");
}

interface ReadIngestBodyOptions {
  maxBytes?: number;
  growsWhenLarge?: boolean;
}

/**
 * The body, read with a hard cap. The gzip path is capped on the
 * decompressed size — that is the size that costs us memory. A caller's
 * `maxBytes` applies to both paths; without one, envelopes get the default
 * envelope cap, or the larger decompressed cap when gzipped.
 */
export async function readIngestBody(
  request: Request,
  options: ReadIngestBodyOptions = {},
): Promise<string> {
  const limits = ingestLimits();
  const gzip = request.headers.get("content-encoding") === "gzip";
  return await readCapped(
    (gzip
      ? request.body?.pipeThrough(new DecompressionStream("gzip"))
      : request.body) ?? null,
    options.maxBytes ??
      (gzip ? limits.maxDecompressedBytes : limits.maxEnvelopeBytes),
    "Request body",
    !gzip && (options.growsWhenLarge ?? true),
  );
}

export async function readBytesCapped(
  stream: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<Buffer<ArrayBuffer>> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of stream ?? []) {
    total += chunk.byteLength;
    if (total > maxBytes) {
      throw status(413, {
        error: `Request body exceeds the ${maxBytes} byte limit`,
      });
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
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
