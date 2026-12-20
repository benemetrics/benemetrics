import { strToU8, zipSync } from "fflate";

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function vlq(value: number) {
  let rest = value < 0 ? (-value << 1) | 1 : value << 1;
  let digits = "";
  do {
    const digit = rest & 31;
    rest >>>= 5;
    digits += alphabet[rest ? digit | 32 : digit];
  } while (rest);
  return digits;
}

export const frameKey = (file: string, fn: string, line: number) => `${file}:${fn}:${line}`;

export interface Bundle {
  filename: string;
  artifact: string;
  source: string;
  map: string;
  columns: Map<string, number>;
}

export function minify(
  frames: [file: string, fn: string, line: number, ...rest: unknown[]][],
  filename: string,
  artifact: string,
): Bundle {
  const unique = [...new Map(frames.map((frame) => [frameKey(...frame.slice(0, 3) as [string, string, number]), frame])).entries()]
    .sort(([a], [b]) => a.localeCompare(b));
  const sources = [...new Set(unique.map(([, [file]]) => file))];
  const names = [...new Set(unique.map(([, [, fn]]) => fn))];
  const columns = new Map<string, number>();
  const segments: string[] = [];
  let source = "";
  let at = { column: 0, source: 0, line: 0, original: 0, name: 0 };
  for (const [key, [file, fn, line]] of unique) {
    columns.set(key, source.length + 1);
    const next = {
      column: source.length,
      source: sources.indexOf(file),
      line: line - 1,
      original: 6 + (line % 23),
      name: names.indexOf(fn),
    };
    segments.push(
      [next.column - at.column, next.source - at.source, next.line - at.line, next.original - at.original, next.name - at.name]
        .map(vlq)
        .join(""),
    );
    at = next;
    source += `function ${fn.replace(/\W/g, "_")}(a){return a}`;
  }
  const sourcesContent = sources.map((file) => {
    const failing = new Map(unique.filter(([, [path]]) => path === file).map(([, [, fn, line]]) => [line, fn]));
    return Array.from({ length: Math.max(...failing.keys()) + 2 }, (_, index) => {
      const fn = failing.get(index + 1);
      return fn ? `export function ${fn.replace(/\W/g, "_")}(input) { return input.items.length; }` : `// ${file}:${index + 1}`;
    }).join("\n");
  });
  const map = JSON.stringify({
    version: 3,
    file: artifact.split("/").at(-1),
    sources,
    sourcesContent,
    names,
    mappings: segments.join(","),
  });
  return { filename, artifact, source, map, columns };
}

export function artifactBundle({ artifact, source, map }: Bundle) {
  const name = artifact.split("/").at(-1)!;
  return zipSync({
    "manifest.json": strToU8(
      JSON.stringify({
        files: {
          [name]: { type: "minified_source", url: artifact, headers: { Sourcemap: `${name}.map` } },
          [`${name}.map`]: { type: "source_map", url: `${artifact}.map` },
        },
      }),
    ),
    [name]: strToU8(source),
    [`${name}.map`]: strToU8(map),
  });
}
