import {
  index, pgTable, text, unique,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm/sql";
import { appSdks } from "./apps";

// A source map's row: its identity and the checksum of its body, which lives
// in the object store at `sourcemaps/<appId>/<checksum>` (see backend/source-maps.ts).
export const sourceMaps = pgTable(
  "source_maps",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    appId: uuid("app_id").notNull().references(() => appSdks.appId),
    release: text("release"),
    dist: text("dist"),
    filename: text("filename").notNull(),
    debugId: uuid("debug_id"),
    checksum: text("checksum").notNull(),
    sourcesChecksum: text("sources_checksum"),
  },
  (table) => [
    // `dist` is part of the identity: the same filename can exist once per
    // distribution. NULLS NOT DISTINCT makes the dist-less upload a single
    // row instead of one per upload.
    unique()
      .on(table.appId, table.release, table.dist, table.filename)
      .nullsNotDistinct(),
    index().on(table.appId, table.debugId),
  ],
);
