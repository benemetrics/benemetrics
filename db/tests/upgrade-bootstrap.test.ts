import { expect, it } from "bun:test";
import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { migrate } from "drizzle-orm/bun-sql/migrator";
import { mkdtemp, readdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

it("boots and applies generated foreign keys with pending legacy cleanup", async () => {
  const server = new URL(process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5433/postgres");
  const name = `upgrade_${crypto.randomUUID().replaceAll("-", "")}`;
  const url = new URL(server);
  url.pathname = `/${name}`;
  const admin = new SQL(server.href, { max: 1 });
  const dir = await mkdtemp(join(tmpdir(), "benemetrics-upgrade-"));
  const migrations = `${import.meta.dir}/../migrations`;
  try {
    for (const entry of (await readdir(migrations)).filter((name) => name < "20261211192609_fluffy_thing"))
      await symlink(`${migrations}/${entry}`, `${dir}/${entry}`, "dir");
    await admin.unsafe(`CREATE DATABASE "${name}"`);
    const old = drizzle(url.href);
    try {
      await migrate(old, { migrationsFolder: dir });
      const [project] = await old.$client`INSERT INTO projects (name) VALUES ('old') RETURNING id`;
      const [app] = await old.$client`INSERT INTO apps (project_id, name, platform) VALUES (${project.id}, 'old', 'frontend') RETURNING id`;
      await old.$client`INSERT INTO app_sdks (app_id, platform, token_hash, token_prefix) VALUES (${app.id}, 'frontend', 'old-hash', 'old')`;
      await old.$client`INSERT INTO issues (app_id, fingerprint, last_seen) VALUES (${app.id}, 'f', now())`;
      await old.$client`INSERT INTO source_maps (app_id, filename, checksum) VALUES (${app.id}, 'old.map', 'old')`;
      await old.$client`DELETE FROM projects WHERE id = ${project.id}`;
      const child = Bun.spawn(["bun", "-e", 'const { closeDb } = await import("./db/index.ts"); await closeDb();'], {
        cwd: process.cwd(), env: { ...process.env, DATABASE_URL: url.href }, stdout: "pipe", stderr: "pipe",
      });
      const [output, error, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      expect({ code, output, error }).toEqual({ code: 0, output: "", error: "" });
      expect(await old.$client`SELECT id FROM apps WHERE id = ${app.id}`).toHaveLength(0);
      expect(await old.$client`SELECT id FROM issues WHERE app_id = ${app.id}`).toHaveLength(0);
      expect(await old.$client`SELECT id FROM source_maps WHERE app_id = ${app.id}`).toHaveLength(0);
      expect(await old.$client`SELECT id FROM jobs WHERE name = 'app.delete' AND payload->>'appId' = ${app.id}`).toHaveLength(1);
      expect(await old.$client`SELECT conname FROM pg_constraint WHERE conname IN ('apps_project_id_projects_id_fkey', 'issues_app_id_apps_id_fkey', 'source_maps_app_id_app_sdks_app_id_fkey')`).toHaveLength(3);
    } finally {
      await old.$client.close();
    }
  } finally {
    await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.close();
    await rm(dir, { recursive: true, force: true });
  }
}, 30000);
