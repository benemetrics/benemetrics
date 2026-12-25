import {
  afterAll, beforeAll, describe, expect,
  it, spyOn, mock,
} from "bun:test";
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
  it("serves none of the ingest routes: they answer a JSON 404, never the SPA", async () => {
    for (const [method, path] of [
      ["POST", "/api/1/envelope/"],
      ["POST", "/api/1/otlp/v1/traces"],
      ["GET", "/api/0/organizations/o/chunk-upload/"],
      ["POST", "/api/benemetrics/flags/track"],
      ["GET", "/ofrep/v1/events"],
      ["POST", "/ofrep/v1/evaluate/flags"],
    ]) {
      const response = await fetch(`${origin}${path}`, { method });
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "Not found" });
    }
  });

  it("loads the ArkType config before anything else", async () => {
    const source = await Bun.file(
      new URL("../index.ts", import.meta.url),
    ).text();
    expect(source.match(/^import .*$/m)?.[0]).toBe(
      'import "./arktype-config";',
    );
  });

  it("serves the SPA at the root and for deep links, HEAD for page requests, favicon.ico, favicon.svg and robots.txt, and a JSON 404 for an unknown API route", async () => {
    {
      for (const path of ["/", "/projects/example/apps/example"]) {
        const response = await fetch(`${origin}${path}`);
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toContain("text/html");
        expect(await response.text()).toContain('src="/assets/main.js"');
      }
    }
    {
      mock.clearAllMocks();
      const response = await fetch(`${origin}/overview`, { method: "HEAD" });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/html");
    }
    {
      mock.clearAllMocks();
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
    }
    {
      mock.clearAllMocks();
      const response = await fetch(`${origin}/api/definitely-not-a-route`);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "Not found" });
    }
  });

  it("serves built assets and does not fall back to HTML for missing assets", async () => {
    const js = await fetch(`${origin}/assets/main.js`);
    expect(js.status).toBe(200);
    expect(js.headers.get("content-type")).toContain("javascript");
    const missing = await fetch(`${origin}/assets/missing.js`);
    expect(missing.status).toBe(404);
  });

  it("caches content-hashed assets for good and revalidates the fixed-name ones, and the fonts for good", async () => {
    {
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
    }
    {
      mock.clearAllMocks();
      const fonts = readdirSync(new URL("../../dist/assets", import.meta.url).pathname, { recursive: true }).map(String).filter((name) => name.endsWith(".woff2"));
      expect(fonts.length).toBeGreaterThan(0);
      for (const font of fonts) {
        const response = await fetch(`${origin}/assets/${font}`);
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      }
    }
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
