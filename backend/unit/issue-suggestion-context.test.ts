import { describe, expect, it } from "bun:test";
import { suggestionContext } from "../domain/issue-suggestion-context";

const cart = [
  "import x from 'x';",
  "",
  "export function other() {",
  "  return 1;",
  "}",
  "",
  "export function CartSummary(cart) {",
  "  const total = 0;",
  "  for (const i of cart.items) {",
  "    total += i.price;",
  "  }",
  "  return total;",
  "}",
  "",
  "export function after() {}",
].join("\n");

const frame = (filename: string, lineno: number, extra = {}) => ({ filename, lineno, in_app: true, ...extra });

describe("suggestionContext frame windows", () => {
  it("includes the whole enclosing function around the failing line, with line numbers", async () => {
    const { text, refs } = await suggestionContext([frame("src/cart.ts", 9, { function: "CartSummary" })], { "src/cart.ts": cart });
    expect(text).toContain("src/cart.ts");
    expect(text).toContain("7| export function CartSummary(cart) {");
    expect(text).toContain("13| }");
    expect(text).toContain("> 9|");
    expect(text).not.toContain("other()");
    expect(text).not.toContain("after()");
    expect(refs).toEqual([{ path: "src/cart.ts", from: 7, to: 13 }]);
  });

  it("finds an arrow function and a method by scanning up to a lower-indented declaration", async () => {
    const source = [
      "const a = 1;",
      "export const load = async (id) => {",
      "  if (id) {",
      "    return fetch(id);",
      "  }",
      "};",
      "class Repo {",
      "  async save(item) {",
      "    await item.write();",
      "  }",
      "}",
    ].join("\n");
    expect((await suggestionContext([frame("a.ts", 4)], { "a.ts": source })).refs).toEqual([{ path: "a.ts", from: 2, to: 6 }]);
    expect((await suggestionContext([frame("a.ts", 9)], { "a.ts": source })).refs).toEqual([{ path: "a.ts", from: 8, to: 10 }]);
  });

  it("falls back to 25 lines either side when no declaration is found, clipped to the file", async () => {
    const lines = Array.from({ length: 100 }, (_, i) => `statement(${i + 1});`);
    const { refs } = await suggestionContext([frame("a.ts", 50)], { "a.ts": lines.join("\n") });
    expect(refs).toEqual([{ path: "a.ts", from: 25, to: 75 }]);
    const edge = await suggestionContext([frame("a.ts", 3)], { "a.ts": lines.join("\n") });
    expect(edge.refs).toEqual([{ path: "a.ts", from: 1, to: 28 }]);
  });

  it("takes at most the 5 newest frames that have sources and skips files not in sources", async () => {
    const sources = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`f${i}.ts`, cart]));
    const frames = [frame("missing.ts", 9), ...Array.from({ length: 8 }, (_, i) => frame(`f${i}.ts`, 9))];
    const { refs } = await suggestionContext(frames, sources);
    expect(refs.map((ref) => ref.path)).toEqual(["f0.ts", "f1.ts", "f2.ts", "f3.ts", "f4.ts"]);
  });

  it("prefers in-app frames, and uses any frame with sources when none is marked in_app", async () => {
    const sources = { "app.ts": cart, "lib.ts": cart };
    const mixed = await suggestionContext([frame("lib.ts", 9, { in_app: false }), frame("app.ts", 9)], sources);
    expect(mixed.refs.map((ref) => ref.path)).toEqual(["app.ts"]);
    const unmarked = await suggestionContext(
      [{ filename: "lib.ts", lineno: 9 }, { filename: "app.ts", lineno: 9 }],
      sources,
    );
    expect(unmarked.refs.map((ref) => ref.path)).toEqual(["lib.ts", "app.ts"]);
  });

  it("keeps a 30-line window around the failing line when the function exceeds the budget", async () => {
    const body = Array.from({ length: 3000 }, (_, i) => `  work(${i}); // ${"x".repeat(30)}`);
    const source = ["export function huge() {", ...body, "}"].join("\n");
    const { text, refs } = await suggestionContext([frame("huge.ts", 1500)], { "huge.ts": source });
    expect(text.length).toBeLessThanOrEqual(60_000);
    expect(text).toContain("> 1500|");
    expect(refs).toHaveLength(1);
    expect(refs[0]!.to - refs[0]!.from).toBeGreaterThanOrEqual(29);
    expect(refs[0]!.to - refs[0]!.from).toBeLessThanOrEqual(31);
    expect(refs[0]!.from).toBeLessThanOrEqual(1500);
    expect(refs[0]!.to).toBeGreaterThanOrEqual(1500);
  });

  it("never exceeds 60000 characters and drops whole windows that do not fit", async () => {
    const big = ["export function big() {", ...Array.from({ length: 450 }, (_, i) => `  call(${i}); // ${"y".repeat(430)}`), "}"].join("\n");
    const sources = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`f${i}.ts`, big]));
    const { text, refs } = await suggestionContext(Array.from({ length: 5 }, (_, i) => frame(`f${i}.ts`, 200)), sources);
    expect(text.length).toBeLessThanOrEqual(60_000);
    expect(refs.length).toBeGreaterThanOrEqual(1);
    expect(refs.length).toBeLessThan(5);
    for (const ref of refs) expect(text).toContain(`${ref.path}`);
  });

  it("windows a minified one-line file without dumping the whole line", async () => {
    const line = "a".repeat(100_000);
    const { text, refs } = await suggestionContext([frame("min.js", 1)], { "min.js": line });
    expect(text.length).toBeLessThan(60_000);
    expect(text).toContain("…");
    expect(refs).toEqual([{ path: "min.js", from: 1, to: 1 }]);
  });

  it("returns empty text and no refs without sources or frames", async () => {
    expect(await suggestionContext([frame("a.ts", 1)], {})).toEqual({ text: "", refs: [] });
    expect(await suggestionContext([], { "a.ts": cart })).toEqual({ text: "", refs: [] });
    expect(await suggestionContext([{ function: "f" }, { filename: "a.ts" }], { "a.ts": cart })).toEqual({ text: "", refs: [] });
  });
});
