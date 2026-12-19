import { afterAll, beforeAll, describe, expect, it, spyOn } from "bun:test";
import { readdirSync } from "node:fs";
import { permissionRuleDAO } from "db/dao/permissions/rules";
import { projectDAO } from "db/dao/projects";
import { scopeDAO } from "db/dao/permissions/scope";
import * as cache from "../cache";
import { call, signIn } from "./helpers";

// The server module sets the admin group and retires the scopes on import.
let server: typeof import("../index").app;
let origin = "";

beforeAll(async () => {
  spyOn(permissionRuleDAO, "setAdminGroup").mockResolvedValue(
    undefined as never,
  );
  spyOn(cache, "forget").mockResolvedValue();
  server = (await import("../index")).app;
  server.listen(0);
  origin = `http://localhost:${server.server!.port}`;
});

afterAll(() => {
  server.stop();
});

describe("server", () => {
  it("loads the ArkType config before anything else", async () => {
    const source = await Bun.file(
      new URL("../index.ts", import.meta.url),
    ).text();
    expect(source.match(/^import .*$/m)?.[0]).toBe(
      'import "./arktype-config";',
    );
  });

  it("serves the SPA at the root and for deep links", async () => {
    for (const path of ["/", "/projects/example/apps/example"]) {
      const response = await fetch(`${origin}${path}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/html");
      expect(await response.text()).toContain('src="/assets/main.js"');
    }
  });

  it("uses the API route for both spellings of a parameterized path", async () => {
    const projectId = "0190f5a0-0000-7000-8000-000000000001";
    for (const suffix of ["", "/"]) {
      const request = new Request(`${origin}/api/projects/${projectId}${suffix}`);
      expect((await server.handle(request)).status).toBe(401);
      expect((await fetch(request)).status).toBe(401);
    }
  });

  it("serves built assets and does not fall back to HTML for missing assets", async () => {
    const js = await fetch(`${origin}/assets/main.js`);
    expect(js.status).toBe(200);
    expect(js.headers.get("content-type")).toContain("javascript");
    const missing = await fetch(`${origin}/assets/missing.js`);
    expect(missing.status).toBe(404);
  });

  it("caches content-hashed assets for good and revalidates the fixed-name ones", async () => {
    const hashed = readdirSync(new URL("../../dist/assets", import.meta.url).pathname).find((name) => /-[a-z0-9]{8,}\./.test(name));
    expect(hashed).toBeDefined();
    const immutable = await fetch(`${origin}/assets/${hashed}`);
    expect(immutable.status).toBe(200);
    expect(immutable.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");

    const js = await fetch(`${origin}/assets/main.js`);
    expect(js.headers.get("cache-control")).toBe("no-cache");
    const etag = js.headers.get("etag");
    expect(etag).toBeTruthy();
    const revalidated = await fetch(`${origin}/assets/main.js`, { headers: { "if-none-match": etag! } });
    expect(revalidated.status).toBe(304);
  });

  it("caches the fonts for good", async () => {
    const fonts = readdirSync(new URL("../../dist/assets", import.meta.url).pathname, { recursive: true }).map(String).filter((name) => name.endsWith(".woff2"));
    expect(fonts.length).toBeGreaterThan(0);
    for (const font of fonts) {
      const response = await fetch(`${origin}/assets/${font}`);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    }
  });

  it("supports HEAD for page requests", async () => {
    const response = await fetch(`${origin}/overview`, { method: "HEAD" });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
  });

  it("serves favicon.ico, favicon.svg and robots.txt", async () => {
    for (const [path, type] of [
      ["/favicon.ico", "image/x-icon"],
      ["/favicon.svg", "image/svg+xml"],
      ["/robots.txt", "text/plain"],
    ]) {
      const response = await server.handle(new Request(`http://unit${path}`));
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toStartWith(type!);
      expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(0);
    }
  });

  it("answers an unknown API route with a JSON 404", async () => {
    const response = await fetch(`${origin}/api/definitely-not-a-route`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Not found" });
  });

  it("maps an unexpected error to a generic 500, hiding its detail", async () => {
    signIn();
    spyOn(scopeDAO, "check").mockResolvedValue({ writable: true });
    spyOn(projectDAO, "findById").mockRejectedValue(
      new Error("connection reset: secret detail"),
    );
    spyOn(console, "error").mockReturnValue();

    const response = await call(
      "GET",
      "/api/projects/0190f5a0-0000-7000-8000-000000000001",
    );
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "Internal Server Error" });
  });
});
