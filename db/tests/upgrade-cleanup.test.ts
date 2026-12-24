import { expect, it } from "bun:test";
import { db } from "db";
import { cleanupLegacyOrphans } from "../upgrade-cleanup";
import { projectDAO } from "../dao/projects";
import { appDAO, appSdkDAO } from "../dao/apps";
import { issueDAO } from "../dao/issues";
import { sourceMapDAO } from "../dao/source-maps";

it("cleans legacy orphans before foreign-key validation and keeps object cleanup queued", async () => {
  const project = await projectDAO.create({ name: "legacy" });
  const app = (await appDAO.create({ projectId: project.id, name: "sdk", platform: "frontend" }))!;
  const serviceProject = await projectDAO.create({ name: "service" });
  const service = (await appDAO.create({ projectId: serviceProject.id, name: "service", platform: "service" }))!;
  const deletedApp = (await appDAO.create({ projectId: serviceProject.id, name: "deleted", platform: "frontend" }))!;
  await appSdkDAO.rotateToken(app.id);
  await appSdkDAO.rotateToken(deletedApp.id);
  await issueDAO.insert(app.id, [{ fingerprint: "legacy", release: null, receivedAt: new Date().toISOString() }]).then(([row]) => row);
  await sourceMapDAO.create(app.id, [{ release: "v", dist: null, filename: "app.map", debugId: null, checksum: "orphan" }]);
  await issueDAO.insert(deletedApp.id, [{ fingerprint: "old-delete", release: null, receivedAt: new Date().toISOString() }]).then(([row]) => row);
  await sourceMapDAO.create(deletedApp.id, [{ release: "v", dist: null, filename: "deleted.map", debugId: null, checksum: "deleted" }]);
  await db.$client`ALTER TABLE issues DROP CONSTRAINT issues_app_id_apps_id_fkey`;
  await db.$client`ALTER TABLE source_maps DROP CONSTRAINT source_maps_app_id_app_sdks_app_id_fkey`;
  await db.$client`ALTER TABLE apps DROP CONSTRAINT apps_project_id_projects_id_fkey`;
  await db.$client`DELETE FROM projects WHERE id = ${project.id}`;
  await db.$client`DELETE FROM apps WHERE id = ${deletedApp.id}`;
  await db.$client`INSERT INTO jobs (name, payload) VALUES ('app.delete', jsonb_build_object('appId', ${deletedApp.id}::uuid))`;
  await db.$client`INSERT INTO source_maps (app_id, filename, checksum) VALUES (${service.id}, 'invalid.map', 'service-orphan')`;

  const deleted: string[] = [];
  const store = { delete: async (key: string) => { deleted.push(key); } } as never;
  await cleanupLegacyOrphans(db.$client, store);
  await cleanupLegacyOrphans(db.$client, store);
  expect(await db.$client`SELECT id FROM apps WHERE id = ${app.id}`).toHaveLength(0);
  expect(await db.$client`SELECT id FROM issues WHERE app_id = ${app.id}`).toHaveLength(0);
  expect(await db.$client`SELECT id FROM issues WHERE app_id = ${deletedApp.id}`).toHaveLength(0);
  expect(await db.$client`SELECT id FROM source_maps WHERE app_id IN (${app.id}, ${service.id}, ${deletedApp.id})`).toHaveLength(0);
  expect(deleted).toEqual([`sourcemaps/${service.id}/service-orphan`]);
  const jobs = await db.$client`SELECT payload FROM jobs WHERE name = 'app.delete' AND payload->>'appId' = ${app.id}`;
  expect(jobs).toHaveLength(1);
  expect(await db.$client`SELECT id FROM jobs WHERE name = 'app.delete' AND payload->>'appId' = ${deletedApp.id}`).toHaveLength(1);
  await db.$client`ALTER TABLE apps ADD CONSTRAINT apps_project_id_projects_id_fkey FOREIGN KEY (project_id) REFERENCES projects(id)`;
  await db.$client`ALTER TABLE issues ADD CONSTRAINT issues_app_id_apps_id_fkey FOREIGN KEY (app_id) REFERENCES apps(id)`;
  await db.$client`ALTER TABLE source_maps ADD CONSTRAINT source_maps_app_id_app_sdks_app_id_fkey FOREIGN KEY (app_id) REFERENCES app_sdks(app_id)`;
});

it("cleans an orphan app while its child foreign keys still exist", async () => {
  const project = await projectDAO.create({ name: "legacy with child constraints" });
  const app = (await appDAO.create({ projectId: project.id, name: "sdk", platform: "frontend" }))!;
  await appSdkDAO.rotateToken(app.id);
  await issueDAO.insert(app.id, [{ fingerprint: "legacy-fk", release: null, receivedAt: new Date().toISOString() }]).then(([row]) => row);
  await sourceMapDAO.create(app.id, [{ release: "v", dist: null, filename: "app.map", debugId: null, checksum: "orphan" }]);
  await db.$client`ALTER TABLE apps DROP CONSTRAINT apps_project_id_projects_id_fkey`;
  await db.$client`DELETE FROM projects WHERE id = ${project.id}`;
  await cleanupLegacyOrphans(db.$client);
  expect(await db.$client`SELECT id FROM apps WHERE id = ${app.id}`).toHaveLength(0);
  expect(await db.$client`SELECT id FROM issues WHERE app_id = ${app.id}`).toHaveLength(0);
  expect(await db.$client`SELECT id FROM source_maps WHERE app_id = ${app.id}`).toHaveLength(0);
  expect(await db.$client`SELECT id FROM jobs WHERE name = 'app.delete' AND payload->>'appId' = ${app.id}`).toHaveLength(1);
  await db.$client`ALTER TABLE apps ADD CONSTRAINT apps_project_id_projects_id_fkey FOREIGN KEY (project_id) REFERENCES projects(id)`;
});

it("keeps an orphan map row when object deletion fails so startup can retry", async () => {
  const project = await projectDAO.create({ name: "retry" });
  const app = (await appDAO.create({ projectId: project.id, name: "service", platform: "service" }))!;
  await db.$client`ALTER TABLE source_maps DROP CONSTRAINT source_maps_app_id_app_sdks_app_id_fkey`;
  await db.$client`INSERT INTO source_maps (app_id, filename, checksum) VALUES (${app.id}, 'invalid.map', 'retry')`;
  await expect(cleanupLegacyOrphans(db.$client, { delete: async () => { throw new Error("object store down"); } } as never)).rejects.toThrow("object store down");
  expect(await db.$client`SELECT id FROM source_maps WHERE app_id = ${app.id}`).toHaveLength(1);
  await cleanupLegacyOrphans(db.$client, { delete: async () => {} } as never);
  expect(await db.$client`SELECT id FROM source_maps WHERE app_id = ${app.id}`).toHaveLength(0);
  await db.$client`ALTER TABLE source_maps ADD CONSTRAINT source_maps_app_id_app_sdks_app_id_fkey FOREIGN KEY (app_id) REFERENCES app_sdks(app_id)`;
});

it("refuses to clean orphans when there is no jobs table to queue their object cleanup", async () => {
  const project = await projectDAO.create({ name: "no jobs" });
  await appDAO.create({ projectId: project.id, name: "sdk", platform: "frontend" });
  await db.$client`ALTER TABLE apps DROP CONSTRAINT apps_project_id_projects_id_fkey`;
  await db.$client`DELETE FROM projects WHERE id = ${project.id}`;
  await db.$client`ALTER TABLE jobs RENAME TO jobs_held`;
  try {
    await expect(cleanupLegacyOrphans(db.$client)).rejects.toThrow("requires the jobs table");
  } finally {
    await db.$client`ALTER TABLE jobs_held RENAME TO jobs`;
  }
  await cleanupLegacyOrphans(db.$client);
  await db.$client`ALTER TABLE apps ADD CONSTRAINT apps_project_id_projects_id_fkey FOREIGN KEY (project_id) REFERENCES projects(id)`;
});
