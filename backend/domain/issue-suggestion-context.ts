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

const common = new Set(["get", "set", "map", "run", "call", "apply", "bind", "then", "catch", "init", "main", "start", "stop", "render", "handle", "update", "create", "delete", "remove", "push", "pop", "filter", "reduce", "forEach", "find", "includes", "join", "split", "slice", "require", "import", "return", "function", "typeof", "async", "await", "console", "log", "Promise", "Object", "Array", "String", "Number", "Boolean", "Error", "JSON", "Math", "Date", "Map", "Set", "if", "for", "while", "switch", "catch", "with", "new"]);

const wordChar = /[\w$]/;

const isName = (name: string) => /^[A-Za-z_$][\w$]*$/.test(name) && name.length >= 3 && !common.has(name);

function hasWord(line: string, name: string, after: (next: string, prev: string) => boolean) {
  for (let at = line.indexOf(name); at !== -1; at = line.indexOf(name, at + 1)) {
    const prev = line[at - 1] ?? "";
    const next = line[at + name.length] ?? "";
    if (!wordChar.test(prev) && after(next, prev)) return true;
  }
  return false;
}

const isCall = (next: string, prev: string) => next === "(" || (prev === "<" && !wordChar.test(next));
const isDefinition = (next: string) => !wordChar.test(next);

function range(lines: string[], from: number, to: number) {
  return [Math.max(1, from), Math.min(lines.length, to)] as const;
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
  const selected = withSource.some((frame) => frame.in_app === true)
    ? withSource.filter((frame) => frame.in_app === true)
    : withSource;
  const sections: string[] = [];
  const refs: SuggestionRef[] = [];
  let used = 0;
  const add = (path: string, from: number, to: number, section: string) => {
    if (
      used + section.length > 60_000 ||
      refs.some((ref) => ref.path === path && ref.from <= from && ref.to >= to)
    )
      return false;
    used += section.length + 2;
    sections.push(section);
    refs.push({ path, from, to });
    return true;
  };
  let failing: { lines: string[]; from: number; to: number } | undefined;
  for (const frame of selected.slice(0, 5)) {
    const lines = sources[frame.filename!]!.split("\n");
    let [from, to] = windowAround(lines, frame.lineno!);
    let section = render(frame, lines, from, to);
    if (used + section.length > 60_000) {
      const line = Math.min(frame.lineno!, lines.length);
      [from, to] = range(lines, line - 15, line + 15);
      section = render(frame, lines, from, to);
    }
    if (add(frame.filename!, from, to, section)) failing ??= { lines, from, to };
  }

  const callerNames = [
    ...new Set(selected.map((frame) => frame.function?.split(".").pop() ?? "").filter(isName)),
  ].slice(0, 10);
  const calleeNames = new Set<string>();
  if (failing) {
    const own = selected[0]!.function?.split(".").pop();
    for (const line of failing.lines.slice(failing.from, failing.to)) {
      for (const match of line.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)) {
        if (isName(match[1]!) && match[1] !== own) calleeNames.add(match[1]!);
      }
    }
  }
  const callees = [...calleeNames].slice(0, 10);
  const hitCount = new Map<string, number>();
  const callerSections: [string, number, number, string, number][] = [];
  const definitions = new Map<string, [string, number, number, string]>();
  let scanned = 0;
  for (const [path, text] of Object.entries(sources)) {
    if (scanned >= 5_000_000) break;
    scanned += text.length;
    await Bun.sleep(0);
    const lines = text.split("\n");
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index]!;
      const isDeclaration = declaration.test(line);
      for (const name of callerNames) {
        if (isDeclaration || (hitCount.get(name) ?? 0) >= 3 || !hasWord(line, name, isCall)) continue;
        hitCount.set(name, (hitCount.get(name) ?? 0) + 1);
        const [from, to] = range(lines, index + 1 - 2, index + 1 + 2);
        callerSections.push([path, from, to, `CALLED BY ${name}\n${render({ filename: path, lineno: index + 1 }, lines, from, to)}`, index + 1]);
      }
      if (!isDeclaration) continue;
      for (const name of callees) {
        if (definitions.has(name) || !hasWord(line, name, isDefinition)) continue;
        const end = functionEnd(lines, index + 1);
        const [from, to] = range(lines, index + 1, Math.min(end ?? index + 40, index + 40));
        definitions.set(name, [path, from, to, `CALLS ${name}\n${render({ filename: path }, lines, from, to)}`]);
      }
    }
  }
  const windows = [...refs];
  for (const [path, from, to, section, line] of callerSections)
    if (!windows.some((ref) => ref.path === path && ref.from <= line && ref.to >= line)) add(path, from, to, section);
  let included = 0;
  for (const name of callees) {
    const found = definitions.get(name);
    if (found && included < 3 && add(...found)) included++;
  }
  return { text: sections.join("\n\n"), refs };
}
