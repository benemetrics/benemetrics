import { describe, expect, it, spyOn } from "bun:test";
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

const summary = [
  "export function CartSummary(cart) {",
  "  const total = formatTotal(cart.items);",
  "  cart.items.map((item) => item.name);",
  "  return tax(total);",
  "}",
].join("\n");

const funcOf = (name: string, lines = 5) =>
  [`export function ${name}(n) {`, ...Array.from({ length: lines }, (_, i) => `  step${i}(n);`), "}"].join("\n");

const stack = (fn = "CartSummary") => [{ filename: "cart.ts", lineno: 2, function: fn, in_app: true }];

describe("suggestionContext callers", () => {
  it("finds callers by name(, .name( and <Name, excluding the definition", async () => {
    const page = ["const a = CartSummary(1);", "const b = view.CartSummary(2);", "const c = <CartSummary cart={x} />;", "", "", "", "const d = CartSummaryFoo(3);"].join("\n");
    const { text } = await suggestionContext(stack(), { "cart.ts": summary, "page.tsx": page });
    expect(text).toContain("CALLED BY CartSummary");
    expect(text).toContain("page.tsx");
    for (const line of ["CartSummary(1)", "view.CartSummary(2)", "<CartSummary cart"]) expect(text).toContain(line);
    expect(text).not.toContain("CartSummaryFoo");
    expect(text.match(/CALLED BY/g)).toHaveLength(3);
    expect(text.split("CALLED BY")[1]).not.toContain("export function CartSummary");
  });

  it("takes at most 3 hits per name with 2 lines of context", async () => {
    const calls = Array.from({ length: 10 }, (_, i) => [`// ${i}a`, `// ${i}b`, `run${i}(CartSummary(${i}));`, `// ${i}c`, `// ${i}d`].join("\n")).join("\n");
    const { text, refs } = await suggestionContext(stack(), { "cart.ts": summary, "page.ts": calls });
    expect(text.match(/CALLED BY/g)).toHaveLength(3);
    const hit = refs.find((ref) => ref.path === "page.ts")!;
    expect(hit.to - hit.from).toBe(4);
  });

  it("ignores names under 3 characters and common words, and treats regex characters literally", async () => {
    const page = "a(1); render(2); get(3); done(4);";
    for (const fn of ["a", "render", "get", "(a+)+$", "foo.*"]) {
      const { text } = await suggestionContext(stack(fn), { "cart.ts": summary, "page.ts": page });
      expect(text).not.toContain("CALLED BY");
    }
  });

  it("uses at most 10 caller names", async () => {
    const names = Array.from({ length: 12 }, (_, i) => `caller${i}`);
    const frames = names.map((function_, i) => ({ filename: "cart.ts", lineno: 2, function: function_, in_app: i < 1 }));
    const page = names.map((name) => `${name}();`).join("\n");
    const { text } = await suggestionContext(frames.map((f) => ({ ...f, in_app: true })), { "cart.ts": summary, "page.ts": page });
    expect(text.match(/CALLED BY/g)!.length).toBeLessThanOrEqual(10);
  });
});

describe("suggestionContext overlap", () => {
  it("skips a caller whose line is already shown in a window, even when its context spills past the edge", async () => {
    const page = Array.from({ length: 60 }, (_, i) => (i === 34 ? "run(CartSummary(1));" : `x${i}`)).join("\n");
    const frames = [
      { filename: "cart.ts", lineno: 2, function: "CartSummary", in_app: true },
      { filename: "page.ts", lineno: 10, function: "Page", in_app: true },
    ];
    const { text, refs } = await suggestionContext(frames, { "cart.ts": summary, "page.ts": page });
    expect(refs.find((ref) => ref.path === "page.ts")).toEqual({ path: "page.ts", from: 1, to: 35 });
    expect(text).not.toContain("CALLED BY");
  });

  it("skips a caller or callee range already inside an included window", async () => {
    const page = Array.from({ length: 20 }, (_, i) => (i === 9 ? "run(CartSummary(1));" : `x${i}`)).join("\n");
    const sources = { "cart.ts": summary, "page.ts": page };
    const frames = [
      { filename: "cart.ts", lineno: 2, function: "CartSummary", in_app: true },
      { filename: "page.ts", lineno: 10, function: "Page", in_app: true },
    ];
    const { text, refs } = await suggestionContext(frames, sources);
    expect(text).not.toContain("CALLED BY");
    expect(refs.filter((ref) => ref.path === "page.ts")).toHaveLength(1);
  });
});

describe("suggestionContext callers budget", () => {
  it("drops caller sections that do not fit in 60000 characters", async () => {
    const names = Array.from({ length: 10 }, (_, i) => `caller${i}`);
    const frames = names.map((function_) => ({ filename: "cart.ts", lineno: 2, function: function_, in_app: true }));
    const page = names.flatMap((name) => Array.from({ length: 3 }, (_, i) => `${name}(${i}); // ${"z".repeat(470)}`)).join("\n");
    const { text } = await suggestionContext(frames, { "cart.ts": summary, "page.ts": page });
    expect(text.length).toBeLessThanOrEqual(60_000);
    expect(text).toContain("FILE cart.ts");
    expect(text.match(/CALLED BY/g)!.length).toBeGreaterThan(0);
  });
});

describe("suggestionContext callees", () => {
  it("includes the definition of functions called in the failing function, not method calls", async () => {
    const sources = { "cart.ts": summary, "money.ts": [funcOf("formatTotal"), funcOf("tax"), funcOf("item")].join("\n") };
    const { text, refs } = await suggestionContext(stack(), sources);
    expect(text).toContain("CALLS formatTotal");
    expect(text).toContain("CALLS tax");
    expect(text).not.toContain("CALLS name");
    expect(text).not.toContain("CALLS map");
    expect(refs.filter((ref) => ref.path === "money.ts")).toEqual([
      { path: "money.ts", from: 1, to: 7 },
      { path: "money.ts", from: 8, to: 14 },
    ]);
  });

  it("includes at most 3 definitions of at most 40 lines", async () => {
    const calls = ["export function CartSummary(cart) {", ...["a1", "b2", "c3", "d4", "e5"].map((n) => `  fn${n}(cart);`), "}"].join("\n");
    const defs = ["a1", "b2", "c3", "d4", "e5"].map((n) => funcOf(`fn${n}`, 60)).join("\n");
    const { text, refs } = await suggestionContext([{ filename: "cart.ts", lineno: 2, function: "CartSummary", in_app: true }], { "cart.ts": calls, "defs.ts": defs });
    expect(text.match(/CALLS /g)).toHaveLength(3);
    for (const ref of refs.filter((r) => r.path === "defs.ts")) expect(ref.to - ref.from + 1).toBeLessThanOrEqual(40);
  });
});

describe("suggestionContext bounds", () => {
  it("stops scanning after 5 MB of text and still returns the windows", async () => {
    const filler = `${"x".repeat(99)}\n`.repeat(30_000);
    const sources = { "cart.ts": summary, "a.ts": filler, "b.ts": filler, "late.ts": "CartSummary(1);" };
    const { text } = await suggestionContext(stack(), sources);
    expect(text).toContain("FILE cart.ts");
    expect(text).not.toContain("late.ts");
  });

  it("yields to the event loop between files", async () => {
    const sleep = spyOn(Bun, "sleep").mockResolvedValue(undefined as never);
    await suggestionContext(stack(), { "cart.ts": summary, "a.ts": "x", "b.ts": "y", "c.ts": "z" });
    expect(sleep.mock.calls.length).toBeGreaterThanOrEqual(4);
    sleep.mockRestore();
  });

  it("orders windows, callers, then callees and stays within 60000 characters", async () => {
    const wide = (n: number) => Array.from({ length: n }, (_, i) => `run(${i}, CartSummary(${i})); // ${"z".repeat(450)}`).join("\n");
    const sources = { "cart.ts": summary, "page.ts": wide(200), "money.ts": [funcOf("formatTotal"), funcOf("tax")].join("\n") };
    const { text } = await suggestionContext(stack(), sources);
    expect(text.length).toBeLessThanOrEqual(60_000);
    expect(text.indexOf("FILE cart.ts")).toBeLessThan(text.indexOf("CALLED BY"));
    expect(text.indexOf("CALLED BY")).toBeLessThan(text.indexOf("CALLS "));
  });
});
