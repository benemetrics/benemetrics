import * as trace from "@jridgewell/trace-mapping";
import { cached, forget, keys } from "./cache";
import { MAX_LIMIT } from "db/dao/cursor";
import { sourceMapDAO } from "db/dao/source-maps";
import { objectStore } from "./object-store";

type SourceMap = {
  release: string | null;
  dist: string | null;
  filename: string;
  debugId: string | null;
  body: string;
  sources?: Record<string, string>;
};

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

export function sourcesFromMap(text: string) {
  let root;
  try {
    root = JSON.parse(text);
  } catch {
    return;
  }
  const found = new Map<string, string | null>();
  const visit = (map: any) => {
    if (Array.isArray(map?.sections)) return map.sections.forEach((section: any) => visit(section?.map));
    if (
      map?.version !== 3 ||
      !Array.isArray(map.sources) ||
      !Array.isArray(map.sourcesContent) ||
      map.sourcesContent.length !== map.sources.length
    )
      return;
    const ignored = new Set([...(map.ignoreList ?? []), ...(map.x_google_ignoreList ?? [])]);
    const { resolvedSources } = new trace.TraceMap(map);
    resolvedSources.forEach((key, index) => {
      const content = map.sourcesContent[index];
      if (
        typeof content !== "string" ||
        ignored.has(index) ||
        /(^|[\\/])(node_modules|vendor)([\\/]|$)/.test(key) ||
        /(^|\/)webpack\/(bootstrap|runtime)/.test(key) ||
        Buffer.byteLength(content) > 200_000
      )
        return;
      found.set(key, found.has(key) && found.get(key) !== content ? null : content);
    });
  };
  try {
    visit(root);
  } catch {
    return;
  }
  const sources: Record<string, string> = {};
  let bytes = 2;
  for (const [key, content] of found) {
    if (content === null) continue;
    bytes += Buffer.byteLength(JSON.stringify(key)) + Buffer.byteLength(JSON.stringify(content)) + 2;
    if (bytes > 4 * 2 ** 20) break;
    sources[key] = content;
  }
  return Object.keys(sources).length > 0 ? sources : undefined;
}

const debugIdFrom = (value: unknown) =>
  typeof value === "string" &&
  /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
    ? value.toLowerCase()
    : null;

export function mapsFromBundle(
  files: Record<string, Uint8Array>,
  release: string | null,
  dist: string | null,
): SourceMap[] | string {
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
    const mapText = utf8.decode(files[path]);
    const body = sourceMapForStorage(mapText);
    if (typeof entry.url !== "string" || !body)
      return `Invalid source map in bundle: ${path}`;
    const debugId = debugIdFrom(header("debug-id", entry.headers));
    // A map is found by its release or by its debug ID; one without
    // either could never be applied.
    if (!release && !debugId)
      return "A release is required for source maps without debug IDs";
    maps.push({
      release,
      dist,
      filename:
        mapNames.get(URL.parse(abs(entry.url))?.pathname ?? "") ?? entry.url,
      body,
      sources: sourcesFromMap(mapText),
      debugId,
    });
  }
  return maps;
}

/**
 * Stores a bundle's maps: each body in the object store, named by its
 * checksum (a body unchanged across releases is stored once), then the rows
 * in one statement, the last map winning a repeated identity. A deleted app
 * takes no rows: the bodies just written are deleted again, as its delete
 * job may have run already.
 */
export async function storeSourceMaps(appId: string, maps: SourceMap[]) {
  const store = objectStore();
  const bodies = new Map<string, string>();
  const rows = new Map<
    string,
    Omit<SourceMap, "body" | "sources"> & { checksum: string; sourcesChecksum: string | null }
  >();
  for (const { body, sources, ...map } of maps) {
    const checksum = Bun.SHA256.hash(body, "hex");
    bodies.set(`sourcemaps/${appId}/${checksum}`, body);
    let sourcesChecksum = null;
    if (sources) {
      const blob = JSON.stringify(sources);
      sourcesChecksum = Bun.SHA256.hash(blob, "hex");
      bodies.set(`sourcemaps/${appId}/${sourcesChecksum}.sources`, blob);
    }
    rows.set(JSON.stringify([map.release, map.dist, map.filename]), {
      ...map,
      checksum,
      sourcesChecksum,
    });
  }
  await Promise.all(
    bodies
      .entries()
      .map(([key, body]) =>
        store.write(key, body, { type: "application/json" }),
      ),
  );
  if ((await sourceMapDAO.create(appId, [...rows.values()])).length === 0)
    await Promise.all(bodies.keys().map((key) => store.delete(key)));
  else await forget(keys.sourceMaps(appId));
}

export async function loadSources(appId: string, checksums: string[]) {
  const store = objectStore();
  const merged: Record<string, string> = Object.create(null);
  const conflicts = new Set<string>();
  let remaining = 25 * 2 ** 20;
  for (const checksum of new Set(checksums)) {
    if (!/^[0-9a-f]{64}$/.test(checksum)) continue;
    const file = store.file(`sourcemaps/${appId}/${checksum}.sources`);
    const stat = await file.stat().catch(missing);
    if (!stat || stat.size > remaining) continue;
    remaining -= stat.size;
    const text = await file.text().catch(missing);
    if (text === undefined) continue;
    for (const [path, content] of Object.entries<string>(JSON.parse(text))) {
      if (path in merged && merged[path] !== content) conflicts.add(path);
      merged[path] = content;
    }
  }
  for (const path of conflicts) delete merged[path];
  return merged;
}

function missing(error: { code?: string }): undefined {
  if (error?.code !== "NoSuchKey" && error?.code !== "NotFound") throw error;
}

// Parsed maps keyed by their object, least recently used first, bounded by
// the size of their map JSON so a few large maps cannot exhaust the
// backend. An object is named by its body's checksum, so it never changes:
// a re-upload names another.
const traceMaps = new Map<string, { bytes: number; map: trace.TraceMap }>();
let cachedBytes = 0;

async function traceMapFor(artifact: { appId: string; checksum: string }) {
  const key = `sourcemaps/${artifact.appId}/${artifact.checksum}`;
  let entry = traceMaps.get(key);
  if (!entry) {
    const mapJson = await objectStore()
      .file(key)
      .text()
      .catch((error) => {
        // Gone with its app (the delete job deletes the rows first).
        if (error?.code !== "NoSuchKey") throw error;
      });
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

export async function symbolicateFrames(
  appId: string,
  payload: any,
  keepChecksums = false,
) {
  const dist = (typeof payload.dist === "string" && payload.dist) || null;
  const release = typeof payload.release === "string" ? payload.release : "";
  const values = payload.exception?.values;
  if (!Array.isArray(values)) return;
  const all = values
    .flatMap((value) => value?.stacktrace?.frames ?? [])
    .filter(Boolean);
  if (!keepChecksums) for (const frame of all) delete frame.sources_checksum;
  const frames = all.filter((frame) => !frame.sources_checksum);
  if (frames.length === 0) return;

  const debugIdOf = new Map<unknown, string>();
  const images = payload.debug_meta?.images;
  for (const image of Array.isArray(images) ? images : []) {
    const { type, code_file, debug_id } = image ?? {};
    const debugId = type === "sourcemap" && debugIdFrom(debug_id);
    if (debugId) debugIdOf.set(code_file, debugId);
  }
  if (!release && !debugIdOf.size) return;
  // The path a `~/` artifact name matches on any scheme and host, as in
  // Sentry: `https://cdn/app.js` and `app:///app.js` are both `~/app.js`.
  const pathOf = (filename: string) =>
    filename[0] === "/" ? filename : URL.parse(filename)?.pathname;
  const basenameOf = (filename: string) => filename.split(/[\\/]/).at(-1)!;
  const { maps: stored } = await cached(keys.sourceMaps(appId), {
    maps: async () => {
      const listed = await sourceMapDAO.list(appId);
      return listed.length < MAX_LIMIT ? listed : null;
    },
  });
  const rows =
    stored ??
    (await sourceMapDAO.find(appId, release, [...debugIdOf.values()], [
      ...new Set(
        frames
          .map(({ filename }) => filename)
          .filter((filename) => typeof filename === "string")
          .flatMap((filename: string) =>
            [filename, pathOf(filename)]
              .filter((name) => name !== undefined)
              .map(basenameOf),
          ),
      ),
    ]));
  const maps = rows
    .filter((row) => row.release === release)
    .map((row) => {
      const file = row.filename.replace(/\.map$/, "");
      return { row, file, base: basenameOf(file) };
    });

  // The artifact for a frame's file. The event's dist wins over the
  // dist-less fallback; an artifact for another dist never applies. Within a
  // dist the exact URL wins, then `~/path`, then the basename. An artifact
  // maps the file named like it, minus `.map`. An ambiguous match maps
  // nothing rather than guess between files that share a name.
  const bestFor = (filename: string) => {
    const debugId = debugIdOf.get(filename);
    const byId = rows.find((row) => row.debugId === debugId);
    if (byId) return byId;
    const path = pathOf(filename);
    const basename = basenameOf(filename);
    const tiers = [
      (candidate: (typeof maps)[number]) => candidate.file === filename,
      (candidate: (typeof maps)[number]) => path !== undefined && candidate.file === `~${path}`,
      (candidate: (typeof maps)[number]) => candidate.base === basename,
    ];
    const found = [dist, null]
      .values()
      .flatMap((inDist) =>
        tiers.map((matches) =>
          maps.filter(
            (candidate) => candidate.row.dist === inDist && matches(candidate),
          ),
        ),
      )
      .find((candidates) => candidates.length > 0);
    return found?.length === 1 ? found[0]!.row : undefined;
  };

  for (const frame of frames) {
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
    if (artifact.sourcesChecksum) frame.sources_checksum = artifact.sourcesChecksum;
    // The SDK's context lines are minified code that no longer matches.
    for (const key of ["context_line", "pre_context", "post_context"])
      delete frame[key];
  }
}
