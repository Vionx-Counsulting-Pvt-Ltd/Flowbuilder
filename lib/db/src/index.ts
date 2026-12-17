import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL must be set. Did you forget to provision a database?",
  );
}

function optionalPositiveInt(name: string): number | undefined {
  const raw = process.env[name]?.trim();
  if (!raw) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive whole number, got "${raw}".`);
  }
  return value;
}

// Optional pool tuning, used by the AWS + Neon deployment. When these are not
// set (as on Replit), node-postgres keeps its own defaults.
export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: optionalPositiveInt("PG_POOL_MAX"),
  idleTimeoutMillis: optionalPositiveInt("PG_IDLE_TIMEOUT_MS"),
  connectionTimeoutMillis: optionalPositiveInt("PG_CONNECTION_TIMEOUT_MS"),
});

// An idle connection can be closed by the server (for example when Neon
// suspends compute or its pooler recycles connections). Without a listener,
// that error would crash the process; the pool simply opens a new connection
// on the next query.
pool.on("error", (error) => {
  console.error("Idle PostgreSQL connection closed unexpectedly", error.message);
});
export const db = drizzle(pool, { schema });

export * from "./schema";
