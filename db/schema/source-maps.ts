import { index, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm/sql";

// A source map's row: its identity and the checksum of its body, which lives
// in the object store at `sourcemaps/<appId>/<checksum>` (see
// backend/source-maps.ts). The app id holds no foreign key: the app delete
// job deletes the rows a page at a time, then the bodies. An upload inserts
// from the app's SDK row under a key-share lock, so none lands on a deleted
// app.
export const sourceMaps = pgTable(
  "source_maps",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    appId: uuid("app_id").notNull(),
    release: text("release"),
    dist: text("dist"),
    filename: text("filename").notNull(),
    debugId: uuid("debug_id"),
    checksum: text("checksum").notNull(),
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
