import { expect, test } from "bun:test";

const css = await Bun.file(import.meta.dir + "/../styles.css").text();
const block = /^\.dark \{([^}]*)\}/m.exec(css)![1]!;
const token = (name: string) => {
  const [l, c, h] = /--[\w-]+:\s*oklch\(([^)]*)\)/.exec(block.match(new RegExp(`--${name}:[^;]*;`))![0])![1]!.split(/\s+/).map(Number);
  const a = c! * Math.cos((h! * Math.PI) / 180);
  const b = c! * Math.sin((h! * Math.PI) / 180);
  const lms = [l! + 0.3963377774 * a + 0.2158037573 * b, l! - 0.1055613458 * a - 0.0638541728 * b, l! - 0.0894841775 * a - 1.291485548 * b].map((v) => v ** 3);
  return [
    4.0767416621 * lms[0]! - 3.3077115913 * lms[1]! + 0.2309699292 * lms[2]!,
    -1.2684380046 * lms[0]! + 2.6097574011 * lms[1]! - 0.3413193965 * lms[2]!,
    -0.0041960863 * lms[0]! - 0.7034186147 * lms[1]! + 1.707614701 * lms[2]!,
  ].map((v) => Math.min(1, Math.max(0, v)));
};
const over = (top: string, alpha: number, bottom: number[]) => token(top).map((v, i) => v * alpha + bottom[i]! * (1 - alpha));
const luminance = ([r, g, b]: number[]) => 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
const ratio = (a: number[], b: number[]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};

const surfaces = ["background", "card", "muted", "code"];

test("text is readable on every surface it sits on", () => {
  for (const surface of surfaces) {
    expect(ratio(token("foreground"), token(surface))).toBeGreaterThanOrEqual(7);
    expect(ratio(token("muted-foreground"), token(surface))).toBeGreaterThanOrEqual(4.5);
    for (const color of ["primary", "destructive", "warning", "success", "info"]) {
      expect(ratio(token(color), token(surface))).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test("coloured text stays readable on its own tint", () => {
  for (const color of ["destructive", "warning", "primary"]) {
    expect(ratio(token(color), over(color, 0.1, token("card")))).toBeGreaterThanOrEqual(4.5);
  }
  expect(ratio(token("accent-foreground"), token("accent"))).toBeGreaterThanOrEqual(4.5);
});

test("text on filled buttons is readable", () => {
  expect(ratio(token("primary-foreground"), token("primary"))).toBeGreaterThanOrEqual(4.5);
  expect(ratio(token("destructive-foreground"), token("destructive"))).toBeGreaterThanOrEqual(4.5);
});

test("cards and borders stand out from the page", () => {
  expect(ratio(token("card"), token("background"))).toBeGreaterThanOrEqual(1.12);
  expect(ratio(token("border"), token("card"))).toBeGreaterThanOrEqual(1.5);
});
