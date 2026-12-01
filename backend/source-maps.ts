import * as trace from "@jridgewell/trace-mapping";
import { sourceMapDAO } from "db/dao/source-maps";
import type { SourceMapInsert } from "db/schema/source-maps";

export function sourceMapForStorage(text: string) {
  try {
    // Drops the sources at any depth: an indexed map (bundlers such as
    // Turbopack emit them) nests its maps in `sections`.
    const map = JSON.parse(text, (key, value) =>
      key === "sourcesContent" ? undefined : value,
    );
    if (map?.version === 3 && trace.AnyMap(map)) return JSON.stringify(map);
  } catch {}
}

const debugIdFrom = (value: unknown) =>
  typeof value === "string" &&
  /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
    ? value.toLowerCase()
    : null;

export function mapsFromBundle(
  files: Record<string, Uint8Array>,
  appId: string,
  release: string | null,
  dist: string | null,
): SourceMapInsert[] | string {
  const utf8 = new TextDecoder();
  let manifest;
  try {
    manifest = JSON.parse(utf8.decode(files["manifest.json"]));
  } catch {
    return "Bundle manifest is not valid JSON";
  }

  // A map is stored under the name of the file that references it, plus
  // `.map`: that is the name a frame's file is matched against.
  // `~/` resolves on a placeholder host; a non-URL makes `URL.parse` null.
  const abs = (url: unknown) => `${url}`.replace(/^~/, "http://_");
  // Header names are case-insensitive: sentry-cli and the bundler
  // plugins spell them differently.
  const header = (name: string, headers: object = {}) =>
    Object.entries(headers).find(([k]) => k.toLowerCase() === name)?.[1];
  const entries = Object.entries<any>(manifest?.files ?? {});
  const mapNames = new Map<string, string>();
  for (const [, entry] of entries) {
    const ref = header("sourcemap", entry?.headers);
    if (entry?.type !== "minified_source" || typeof ref !== "string") continue;
    const mapPath = URL.parse(abs(ref), abs(entry.url))?.pathname;
    if (mapPath) mapNames.set(mapPath, `${entry.url}.map`);
  }

  const maps = [];
  for (const [path, entry] of entries) {
    if (entry?.type !== "source_map") continue;
    const mapJson = sourceMapForStorage(utf8.decode(files[path]));
    if (typeof entry.url !== "string" || !mapJson)
      return `Invalid source map in bundle: ${path}`;
    const debugId = debugIdFrom(header("debug-id", entry.headers));
    // A map is found by its release or by its debug ID; one without
    // either could never be applied.
    if (!release && !debugId)
      return "A release is required for source maps without debug IDs";
    maps.push({
      appId,
      release,
      dist,
      filename:
        mapNames.get(URL.parse(abs(entry.url))?.pathname ?? "") ?? entry.url,
      mapJson,
      debugId,
    });
  }
  return maps;
}

// Parsed maps keyed by artifact id and version, least recently used first,
// bounded by the size of their map JSON so a few large maps cannot exhaust
// the backend. A re-upload on any replica bumps `updatedAt`, so the stale
// parse is never hit again and ages out.
const traceMaps = new Map<string, { bytes: number; map: trace.TraceMap }>();
let cachedBytes = 0;

async function traceMapFor(artifact: { id: string; updatedAt: string }) {
  const key = `${artifact.id}@${artifact.updatedAt}`;
  let entry = traceMaps.get(key);
  if (!entry) {
    const mapJson = await sourceMapDAO.findBody(artifact.id);
    if (mapJson === undefined) return;
    entry = { bytes: mapJson.length, map: trace.AnyMap(mapJson) };
  }
  // No await from here on, so concurrent loads cannot double-count bytes.
  cachedBytes += entry.bytes - (traceMaps.get(key)?.bytes ?? 0);
  traceMaps.delete(key);
  traceMaps.set(key, entry);
  for (const [cached, { bytes }] of traceMaps) {
    if (cachedBytes <= 64 * 2 ** 20 || cached === key) break;
    cachedBytes -= bytes;
    traceMaps.delete(cached);
  }
  return entry.map;
}

export async function symbolicateFrames(appId: string, payload: any) {
  const dist = (typeof payload.dist === "string" && payload.dist) || null;
  const release = typeof payload.release === "string" ? payload.release : "";
  const values = payload.exception?.values;
  if (!Array.isArray(values)) return;

  const debugIdOf = new Map<unknown, string>();
  const images = payload.debug_meta?.images;
  for (const image of Array.isArray(images) ? images : []) {
    const { type, code_file, debug_id } = image ?? {};
    const debugId = type === "sourcemap" && debugIdFrom(debug_id);
    if (debugId) debugIdOf.set(code_file, debugId);
  }
  if (!release && !debugIdOf.size) return;
  // Newest first, so `find` picks a debug ID's latest upload.
  const rows = await sourceMapDAO.find(appId, release, debugIdOf.values());
  const maps = rows.filter((row) => row.release === release);

  // The artifact for a frame's file. The event's dist wins over the
  // dist-less fallback; an artifact for another dist never applies. Within a
  // dist the exact URL wins, then `~/path`, then the basename. An artifact
  // maps the file named like it, minus `.map`. An ambiguous match maps
  // nothing rather than guess between files that share a name.
  const bestFor = (filename: string) => {
    const debugId = debugIdOf.get(filename);
    const byId = rows.find((row) => row.debugId === debugId);
    if (byId) return byId;
    // The path a `~/` artifact name matches on any scheme and host, as in
    // Sentry: `https://cdn/app.js` and `app:///app.js` are both `~/app.js`.
    const path = filename[0] === "/" ? filename : URL.parse(filename)?.pathname;
    const basename = filename.split(/[\\/]/).at(-1);
    const tiers = [
      (file: string) => file === filename,
      (file: string) => path !== undefined && file === `~${path}`,
      (file: string) => file.split(/[\\/]/).at(-1) === basename,
    ];
    const found = [dist, null]
      .values()
      .flatMap((inDist) =>
        tiers.map((matches) =>
          maps.filter(
            (candidate) =>
              candidate.dist === inDist &&
              matches(candidate.filename.replace(/\.map$/, "")),
          ),
        ),
      )
      .find((candidates) => candidates.length > 0);
    return found?.length === 1 ? found[0] : undefined;
  };

  const frames = values.flatMap((value) => value?.stacktrace?.frames ?? []);
  for (const frame of frames.filter(Boolean)) {
    const { filename, lineno, colno } = frame;
    if (
      typeof filename !== "string" ||
      ![lineno, colno].every(Number.isFinite) ||
      lineno < 1
    )
      continue;
    const artifact = bestFor(filename);
    const traceMap = artifact && (await traceMapFor(artifact));
    if (!traceMap) continue;

    // Sentry columns are 1-based; source map columns are 0-based.
    const { source, line, column } = trace.originalPositionFor(traceMap, {
      line: lineno,
      column: Math.max(colno - 1, 0),
    });
    // No mapping, an unmapped (generated-only) segment, or a malformed map
    // whose segment points past `sources` (trace-mapping yields undefined).
    if (!source) continue;

    Object.assign(frame, { filename: source, lineno: line, colno: column + 1 });
    // The SDK's context lines are minified code that no longer matches.
    for (const key of ["context_line", "pre_context", "post_context"])
      delete frame[key];
  }
}
