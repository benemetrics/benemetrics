import tailwind from "bun-plugin-tailwind";
import { cp, mkdir, readdir, watch } from "node:fs/promises";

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
  let css = await Bun.file("dist/assets/main.css").text();
  for (const family of ["space-grotesk", "jetbrains-mono"]) {
    const dir = `frontend/node_modules/@fontsource-variable/${family}/files`;
    for (const name of await readdir(dir)) {
      if (!/-latin(-ext)?-wght-normal\.woff2$/.test(name)) continue;
      const bytes = await Bun.file(`${dir}/${name}`).bytes();
      const hashed = name.replace(".woff2", `-${Bun.hash(bytes).toString(36).padStart(8, "0")}.woff2`);
      await Bun.write(`dist/assets/${hashed}`, bytes);
      css = css.replaceAll(`/assets/fonts/${name}`, `/assets/${hashed}`);
    }
  }
  await Bun.write("dist/assets/main.css", css);
  await cp("frontend/public", "dist/public", { recursive: true });
  await cp("frontend/public/favicon.ico", "dist/assets/favicon.ico");
}

await build();
if (process.argv.includes("--watch")) {
  for await (const event of watch("frontend", { recursive: true })) {
    if (event.filename && !event.filename.includes("node_modules") && !event.filename.includes("src/test/")) await build();
  }
}
