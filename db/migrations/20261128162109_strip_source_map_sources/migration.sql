-- Source code is no longer stored: drop the embedded sources from uploaded maps.
-- `updated_at` moves so running backends re-read the stripped maps.
UPDATE "source_maps"
SET "map_json" = ("map_json"::jsonb - 'sourcesContent')::text, "updated_at" = now()
WHERE "map_json"::jsonb ? 'sourcesContent';
