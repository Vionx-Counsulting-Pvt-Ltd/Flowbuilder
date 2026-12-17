// Records the 0000_baseline migration as already applied, without running it.
//
// Use this once on a database that already has the FlowBuilder tables, such as
// a Neon database restored from the Replit database with pg_restore. After
// that, `pnpm --filter @workspace/db run migrate` only applies newer migrations.
//
// Do not use it on an empty database: run `migrate` there instead, which
// creates the tables from the baseline.
//
// Usage: DATABASE_URL=... pnpm --filter @workspace/db run migrate:mark-baseline
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../drizzle");

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL must be set.");
  process.exit(1);
}

const journal = JSON.parse(await readFile(path.join(migrationsDir, "meta/_journal.json"), "utf8"));
const baseline = journal.entries.find((entry) => entry.idx === 0);
if (!baseline) {
  console.error("No baseline migration found in drizzle/meta/_journal.json.");
  process.exit(1);
}
const sqlText = await readFile(path.join(migrationsDir, `${baseline.tag}.sql`), "utf8");
const hash = createHash("sha256").update(sqlText).digest("hex");

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
try {
  const { rows: tables } = await client.query(
    "select to_regclass('public.flow_tenants') is not null as present",
  );
  if (!tables[0].present) {
    console.error(
      "This database has no FlowBuilder tables. Run `migrate` instead of marking the baseline.",
    );
    process.exitCode = 1;
  } else {
    await client.query("begin");
    await client.query('create schema if not exists "drizzle"');
    await client.query(
      'create table if not exists "drizzle"."__drizzle_migrations" (id serial primary key, hash text not null, created_at bigint)',
    );
    const { rows: existing } = await client.query(
      'select 1 from "drizzle"."__drizzle_migrations" where created_at >= $1 limit 1',
      [baseline.when],
    );
    if (existing.length) {
      console.log(`${baseline.tag} is already recorded. Nothing to do.`);
    } else {
      await client.query(
        'insert into "drizzle"."__drizzle_migrations" (hash, created_at) values ($1, $2)',
        [hash, baseline.when],
      );
      console.log(`Recorded ${baseline.tag} as applied.`);
    }
    await client.query("commit");
  }
} catch (error) {
  await client.query("rollback").catch(() => {});
  throw error;
} finally {
  await client.end();
}
