import { expect, test } from "bun:test";
import tailwind from "bun-plugin-tailwind";

test("the browser bundle carries no server-side validator", async () => {
  const result = await Bun.build({
    entrypoints: [import.meta.dir + "/../../main.tsx"],
    target: "browser",
    splitting: true,
    metafile: true,
    external: ["/assets/fonts/*"],
    plugins: [tailwind],
  });
  expect(result.success).toBe(true);
  const inputs = Object.keys(result.metafile!.inputs);
  expect(inputs.filter((path) => /node_modules\/(arktype|@ark)\//.test(path))).toEqual([]);
}, 60000);
