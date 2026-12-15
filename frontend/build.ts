import tailwind from "bun-plugin-tailwind";
import { cp, mkdir, watch } from "node:fs/promises";

async function build() {
  await mkdir("dist/assets", { recursive: true });
  const result = await Bun.build({
    entrypoints: ["./frontend/main.tsx"],
    outdir: "dist/assets",
    target: "browser",
    publicPath: "/assets/",
    splitting: true,
    external: ["/assets/fonts/*"],
    minify: process.env.NODE_ENV === "production",
    naming: { entry: "[name].[ext]", chunk: "[name]-[hash].[ext]", asset: "[name]-[hash].[ext]" },
    plugins: [tailwind],
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    if (!process.argv.includes("--watch")) process.exit(1);
    return;
  }
  for (const family of ["space-grotesk", "jetbrains-mono"])
    await cp(`frontend/node_modules/@fontsource-variable/${family}/files`, "dist/assets/fonts", {
      recursive: true,
      filter: (path) => !/\.woff2?$/.test(path) || /-latin(-ext)?-wght-normal\.woff2$/.test(path),
    });
  await cp("frontend/public", "dist/public", { recursive: true });
  await cp("frontend/public/favicon.ico", "dist/assets/favicon.ico");
}

await build();
if (process.argv.includes("--watch")) {
  for await (const event of watch("frontend", { recursive: true })) {
    if (event.filename && !event.filename.includes("node_modules") && !event.filename.includes("src/test/")) await build();
  }
}
