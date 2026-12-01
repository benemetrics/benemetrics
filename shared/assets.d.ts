// A `.wasm` import with `{ type: "file" }` is the asset's path (Bun) or URL
// (browser bundle).
declare module "*.wasm" {
  const path: string;
  export default path;
}
