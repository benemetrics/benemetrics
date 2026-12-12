import { boolean, index, pgTable, pgView, text, uuid } from "drizzle-orm/pg-core";
import { eq } from "drizzle-orm";
import { sql } from "drizzle-orm/sql";
import { isoTimestamp } from "./timestamps";

export const projects = pgTable(
  "projects",
  {
    id: uuid("id")
      .default(sql`uuidv7()`)
      .primaryKey(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    active: boolean("active").notNull().default(true),
    updatedAt: isoTimestamp("updated_at")
      .notNull()
      .default(sql`now()`)
      .$onUpdate(() => sql`now()`),
  },
  // The admin project search: a name prefix, case-insensitive, in name
  // order. A btree in C collation serves the prefix as a range for any
  // length, empty and one letter included, which a trigram index cannot.
  (t) => [
    index("projects_search_index").on(sql`lower(${t.name}) collate "C"`, t.id),
  ],
);

export const activeProjects = pgView("active_projects").as((qb) =>
  qb.select().from(projects).where(eq(projects.active, true)),
);

export const activeProjectPublicFields = {
  id: activeProjects.id,
  name: activeProjects.name,
  description: activeProjects.description,
  updatedAt: activeProjects.updatedAt,
};

export const projectPublicFields = {
  id: projects.id,
  name: projects.name,
  description: projects.description,
  updatedAt: projects.updatedAt,
};

export type ProjectInsert = typeof projects.$inferInsert;
