import {
  bytea,
  index,
  pgTable,
  primaryKey,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { isoTimestamp } from "./timestamps";
import { sql } from "drizzle-orm/sql";
import { apps } from "./apps";

export const sourceMaps = pgTable(
  "source_maps",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    appId: uuid("app_id")
      .references(() => apps.id, { onDelete: "cascade" })
      .notNull(),
    release: text("release"),
    dist: text("dist"),
    filename: text("filename").notNull(),
    debugId: uuid("debug_id"),
    mapJson: text("map_json").notNull(),
    updatedAt: isoTimestamp("updated_at")
      .notNull()
      .default(sql`now()`)
      .$onUpdate(() => sql`now()`),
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

export type SourceMapInsert = typeof sourceMaps.$inferInsert;

export const sourceMapTokens = pgTable(
  "source_map_tokens",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    appId: uuid("app_id")
      .notNull()
      .references(() => apps.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    tokenPrefix: text("token_prefix").notNull(),
    createdBy: text("created_by").notNull(),
    lastUsedAt: isoTimestamp("last_used_at"),
  },
  (t) => [unique().on(t.appId), unique().on(t.tokenHash)],
);

export const sourceMapChunks = pgTable(
  "source_map_chunks",
  {
    appId: uuid("app_id")
      .references(() => apps.id, { onDelete: "cascade" })
      .notNull(),
    checksum: text("checksum").notNull(),
    bytes: bytea("bytes").notNull(),
    createdAt: isoTimestamp("created_at")
      .notNull()
      .default(sql`now()`),
  },
  (t) => [primaryKey({ columns: [t.appId, t.checksum] })],
);
