import type { SQL } from "bun";
import { objectStore } from "../backend/object-store";

/** Finish database cleanup left by the old delete jobs before adding FKs. */
export async function cleanupLegacyOrphans(sql: SQL, store = objectStore()): Promise<void> {
  const [tables] = await sql`SELECT to_regclass('public.apps') IS NOT NULL AS apps,
    to_regclass('public.projects') IS NOT NULL AS projects,
    to_regclass('public.issues') IS NOT NULL AS issues,
    to_regclass('public.source_maps') IS NOT NULL AS maps,
    to_regclass('public.app_sdks') IS NOT NULL AS sdks,
    to_regclass('public.jobs') IS NOT NULL AS jobs`;
  if (!tables.apps || !tables.projects || !tables.issues || !tables.maps || !tables.sdks) return;
  const [constraints] = await sql`SELECT
    EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.apps'::regclass AND conname = 'apps_project_id_projects_id_fkey') AS apps,
    EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.issues'::regclass AND conname = 'issues_app_id_apps_id_fkey') AS issues,
    EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.source_maps'::regclass AND conname = 'source_maps_app_id_app_sdks_app_id_fkey') AS maps`;
  if (constraints.apps && constraints.issues && constraints.maps) return;
  if (!tables.jobs) {
    const [orphans] = await sql`SELECT
      EXISTS (SELECT 1 FROM apps a WHERE NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = a.project_id)) OR
      EXISTS (SELECT 1 FROM issues i WHERE NOT EXISTS (SELECT 1 FROM apps a WHERE a.id = i.app_id)) OR
      EXISTS (SELECT 1 FROM source_maps m WHERE NOT EXISTS (SELECT 1 FROM app_sdks s WHERE s.app_id = m.app_id)) AS present`;
    if (orphans.present) throw new Error("Legacy cleanup requires the jobs table; upgrade to the previous version first");
    return;
  }

  if (!constraints.apps) {
    for (;;) {
      const rows = await sql`SELECT a.id FROM apps a
        WHERE NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = a.project_id) LIMIT 100`;
      if (rows.length === 0) break;
      const ids = rows.map((row: { id: string }) => row.id);
      await sql`INSERT INTO jobs (name, payload)
        SELECT 'app.delete', jsonb_build_object('appId', a.id) FROM apps a
        WHERE a.id = ANY(${ids}::uuid[])
          AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = a.project_id)
          AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.name = 'app.delete' AND j.payload->>'appId' = a.id::text)`;
      for (;;) {
        const removed = await sql`DELETE FROM issues WHERE id IN (
          SELECT i.id FROM issues i WHERE i.app_id = ANY(${ids}::uuid[])
            AND EXISTS (SELECT 1 FROM apps a WHERE a.id = i.app_id AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = a.project_id)) LIMIT 1000
        ) RETURNING id`;
        if (removed.length === 0) break;
      }
      for (;;) {
        const removed = await sql`DELETE FROM source_maps WHERE id IN (
          SELECT m.id FROM source_maps m WHERE m.app_id = ANY(${ids}::uuid[])
            AND EXISTS (SELECT 1 FROM apps a WHERE a.id = m.app_id AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = a.project_id)) LIMIT 1000
        ) RETURNING id`;
        if (removed.length === 0) break;
      }
      await sql`DELETE FROM apps WHERE id = ANY(${ids}::uuid[])
        AND NOT EXISTS (SELECT 1 FROM projects WHERE projects.id = apps.project_id)`;
    }
  }

  // Keep the old app-delete jobs: they still remove source-map bodies. If an
  // orphan lacks a job, enqueue one before removing any of its rows.
  for (;;) {
    const queued = await sql`INSERT INTO jobs (name, payload)
      SELECT 'app.delete', jsonb_build_object('appId', orphan.app_id)
      FROM (
        (SELECT app_id FROM issues i WHERE NOT EXISTS (SELECT 1 FROM apps WHERE apps.id = i.app_id)
          AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.name = 'app.delete' AND j.payload->>'appId' = i.app_id::text) LIMIT 100)
        UNION
        (SELECT app_id FROM source_maps m WHERE NOT EXISTS (SELECT 1 FROM apps WHERE apps.id = m.app_id)
          AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.name = 'app.delete' AND j.payload->>'appId' = m.app_id::text) LIMIT 100)
      ) orphan
      LIMIT 100 RETURNING id`;
    if (queued.length === 0) break;
  }
  if (!constraints.issues) {
    for (;;) {
      const removed = await sql`DELETE FROM issues WHERE id IN (
        SELECT id FROM issues i WHERE NOT EXISTS (SELECT 1 FROM apps a WHERE a.id = i.app_id) LIMIT 1000
      ) RETURNING id`;
      if (removed.length === 0) break;
    }
  }
  if (!constraints.maps) {
    for (;;) {
      const rows = await sql`SELECT m.id, m.app_id, m.checksum, EXISTS (SELECT 1 FROM apps a WHERE a.id = m.app_id) AS app_exists
        FROM source_maps m WHERE NOT EXISTS (SELECT 1 FROM app_sdks s WHERE s.app_id = m.app_id) LIMIT 200`;
      if (rows.length === 0) break;
      for (const row of rows) {
        if (row.app_exists) await store.delete(`sourcemaps/${row.app_id}/${row.checksum}`);
      }
      await sql`DELETE FROM source_maps WHERE id = ANY(${rows.map((row: { id: string }) => row.id)}::uuid[])`;
    }
  }
}
