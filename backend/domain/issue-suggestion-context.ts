import type { SuggestionRef } from "shared/ai";

export type ContextFrame = {
  filename?: string;
  function?: string;
  lineno?: number;
  in_app?: boolean;
};

const declaration =
  /^\s*(export\s+)?(default\s+)?(async\s+)?function\b|^\s*(export\s+)?(const|let|var)\s+[\w$]+\s*(:[^=]+)?=\s*(async\s*)?(\([^)]*\)|[\w$]+)\s*(:[^=]+)?=>|^\s*(public\s+|private\s+|protected\s+|static\s+|async\s+|get\s+|set\s+)*(?!(if|for|while|switch|catch|with|else|return)\b)[\w$]+\s*\([^)]*\)\s*(:\s*[^{]+)?\{\s*$/;

const indentOf = (line: string) => line.length - line.trimStart().length;

function functionEnd(lines: string[], start: number) {
  let depth = 0;
  let seen = false;
  for (let index = start; index <= lines.length; index++) {
    const code = lines[index - 1]!
      .replace(/(["'`])(?:\\.|(?!\1).)*\1/g, "")
      .replace(/\/\/.*$/, "");
    for (const char of code) {
      if (char === "{") {
        depth++;
        seen = true;
      } else if (char === "}") depth--;
    }
    if (seen && depth <= 0) return index;
  }
}

function windowAround(lines: string[], line: number): [number, number] {
  const failing = Math.min(Math.max(line, 1), lines.length);
  for (let index = failing; index >= 1; index--) {
    if (!declaration.test(lines[index - 1]!)) continue;
    if (index !== failing && indentOf(lines[index - 1]!) >= indentOf(lines[failing - 1]!)) continue;
    const end = functionEnd(lines, index);
    if (end !== undefined && end >= failing) return [index, end];
  }
  return [Math.max(1, failing - 25), Math.min(lines.length, failing + 25)];
}

function render(frame: ContextFrame, lines: string[], from: number, to: number) {
  const numbered = lines.slice(from - 1, to).map((text, offset) => {
    const number = from + offset;
    return `${number === frame.lineno ? "> " : "  "}${number}| ${text.length > 500 ? `${text.slice(0, 500)}…` : text}`;
  });
  return [`FILE ${frame.filename} lines ${from}-${to}${frame.function ? ` (${frame.function})` : ""}`, ...numbered].join("\n");
}

export async function suggestionContext(
  frames: ContextFrame[],
  sources: Record<string, string>,
): Promise<{ text: string; refs: SuggestionRef[] }> {
  const withSource = frames.filter(
    (frame) =>
      typeof frame.filename === "string" &&
      Number.isFinite(frame.lineno) &&
      Object.hasOwn(sources, frame.filename),
  );
  const inApp = withSource.filter((frame) => frame.in_app === true);
  const sections: string[] = [];
  const refs: SuggestionRef[] = [];
  let used = 0;
  for (const frame of (inApp.length > 0 ? inApp : withSource).slice(0, 5)) {
    const lines = sources[frame.filename!]!.split("\n");
    let [from, to] = windowAround(lines, frame.lineno!);
    let section = render(frame, lines, from, to);
    if (used + section.length > 60_000) {
      from = Math.max(1, Math.min(frame.lineno!, lines.length) - 15);
      to = Math.min(lines.length, Math.min(frame.lineno!, lines.length) + 15);
      section = render(frame, lines, from, to);
    }
    if (
      used + section.length > 60_000 ||
      refs.some((ref) => ref.path === frame.filename && ref.from === from && ref.to === to)
    )
      continue;
    used += section.length + 2;
    sections.push(section);
    refs.push({ path: frame.filename!, from, to });
  }
  return { text: sections.join("\n\n"), refs };
}
