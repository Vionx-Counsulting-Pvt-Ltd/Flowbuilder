import { readMigrationFiles } from "drizzle-orm/migrator";
import pg from "pg";
import { workspaceMigrationsDir } from "./config";

// Applies pending workspace migrations to one company database.
//
// It writes the same bookkeeping table as drizzle-kit (drizzle.__drizzle_migrations),
// but runs everything in a single transaction behind a transaction-scoped
// advisory lock, so several API tasks starting at once (or a pooled Neon
// connection) cannot apply the same migration twice.
export async function migrateWorkspaceDatabase(connectionString: string): Promise<number> {
  const migrations = readMigrationFiles({ migrationsFolder: workspaceMigrationsDir() });
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('flowbuilder:workspace-migrations'))");
    await client.query('CREATE SCHEMA IF NOT EXISTS "drizzle"');
    await client.query(`CREATE TABLE IF NOT EXISTS "drizzle"."__drizzle_migrations" (
      id SERIAL PRIMARY KEY,
      hash text NOT NULL,
      created_at bigint
    )`);
    const { rows } = await client.query<{ created_at: string }>(
      'SELECT created_at FROM "drizzle"."__drizzle_migrations" ORDER BY created_at DESC LIMIT 1',
    );
    const lastApplied = rows[0] ? Number(rows[0].created_at) : -1;
    let applied = 0;
    for (const migration of migrations) {
      if (migration.folderMillis <= lastApplied) continue;
      for (const statement of migration.sql) {
        if (statement.trim()) await client.query(statement);
      }
      await client.query(
        'INSERT INTO "drizzle"."__drizzle_migrations" (hash, created_at) VALUES ($1, $2)',
        [migration.hash, migration.folderMillis],
      );
      applied += 1;
    }
    await client.query("COMMIT");
    return applied;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    await client.end().catch(() => undefined);
  }
}
