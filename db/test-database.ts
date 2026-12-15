import { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import { migrate } from "drizzle-orm/bun-sql/migrator";

const migrationsFolder = `${import.meta.dir}/migrations`;

/**
 * A database of its own for a test file, on the test server
 * (`TEST_DATABASE_URL`, the compose `postgres-test`), so files run in
 * parallel. It is a copy of a template holding every migration: a copy
 * takes a fraction of a second, migrating takes seconds. The template is
 * named by the hash of the migrations, so a new migration builds a new one,
 * and is built under an advisory lock, so parallel files build it once. It
 * is built under another name and renamed when done, so a failed build
 * never leaves a template behind. Returns the copy's URL, and its drop for
 * the file's end.
 */
export async function testDatabase() {
  const server = new URL(
    process.env.TEST_DATABASE_URL ??
      "postgres://postgres:postgres@localhost:5433/postgres",
  );
  const urlOf = (name: string) =>
    Object.assign(new URL(server), { pathname: `/${name}` }).href;
  const hasher = new Bun.CryptoHasher("sha1");
  for (const file of [
    ...new Bun.Glob("*/migration.sql").scanSync(migrationsFolder),
  ].sort())
    hasher.update(await Bun.file(`${migrationsFolder}/${file}`).text());
  const template = `template_${hasher.digest("hex").slice(0, 16)}`;

  const admin = new SQL(server.href, { max: 1 });
  await admin`select pg_advisory_lock(hashtext(${template}))`;
  try {
    const [built] =
      await admin`select 1 from pg_database where datname = ${template}`;
    if (!built) {
      const building = `${template}_building`;
      await admin.unsafe(`drop database if exists "${building}" with (force)`);
      await admin.unsafe(`create database "${building}"`);
      const db = drizzle(urlOf(building));
      await migrate(db, { migrationsFolder });
      await db.$client.close();
      await admin.unsafe(
        `alter database "${building}" rename to "${template}"`,
      );
    }
  } finally {
    await admin`select pg_advisory_unlock(hashtext(${template}))`;
  }

  const name = `test_${crypto.randomUUID().replaceAll("-", "")}`;
  await admin.unsafe(`create database "${name}" template "${template}"`);
  return {
    url: urlOf(name),
    drop: async () => {
      await admin.unsafe(`drop database if exists "${name}" with (force)`);
      await admin.close();
    },
  };
}
