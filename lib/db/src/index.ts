import { AsyncLocalStorage } from "node:async_hooks";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";
import * as controlSchema from "./control-schema";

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

export type PoolOptions = {
  max?: number;
  idleTimeoutMillis?: number;
  connectionTimeoutMillis?: number;
};

function createPool(connectionString: string, options: PoolOptions, label: string): pg.Pool {
  const created = new Pool({ connectionString, ...options });
  // An idle connection can be closed by the server (for example when Neon
  // suspends compute or its pooler recycles connections). Without a listener,
  // that error would crash the process; the pool simply opens a new connection
  // on the next query.
  created.on("error", (error) => {
    console.error(`Idle PostgreSQL connection closed unexpectedly (${label})`, error.message);
  });
  return created;
}

// The platform (control) database. It holds the company registry and, for
// workspaces created before database-per-company, their shared data.
// Optional pool tuning is set by the AWS deployment; otherwise node-postgres
// keeps its own defaults.
export const pool = createPool(
  process.env.DATABASE_URL,
  {
    max: optionalPositiveInt("PG_POOL_MAX"),
    idleTimeoutMillis: optionalPositiveInt("PG_IDLE_TIMEOUT_MS"),
    connectionTimeoutMillis: optionalPositiveInt("PG_CONNECTION_TIMEOUT_MS"),
  },
  "platform",
);

export type Database = NodePgDatabase<typeof schema>;

export const defaultDb: Database = drizzle(pool, { schema });

// Control-plane queries (companies, user directory, platform audit).
export const controlDb = drizzle(pool, { schema: controlSchema });

// A company's own database: workspace data for exactly one company.
export function createDatabase(
  connectionString: string,
  options: PoolOptions = {},
  label = "company",
): { db: Database; pool: pg.Pool } {
  const companyPool = createPool(connectionString, options, label);
  return { db: drizzle(companyPool, { schema }), pool: companyPool };
}

const databaseContext = new AsyncLocalStorage<Database>();

// Runs fn with `db` bound to the given database. Everything awaited inside
// fn (route handlers, helpers, transactions) uses that database.
export function runWithDatabase<T>(database: Database, fn: () => T): T {
  return databaseContext.run(database, fn);
}

export function currentDatabase(): Database {
  return databaseContext.getStore() ?? defaultDb;
}

// `db` is the workspace database for the current request: the signed-in
// user's company database inside runWithDatabase, otherwise the platform
// database. Code can keep importing `db` and stay unaware of routing.
export const db: Database = new Proxy(defaultDb, {
  get(_target, property) {
    const target = currentDatabase();
    const value = Reflect.get(target, property, target);
    return typeof value === "function" ? value.bind(target) : value;
  },
});

export * from "./schema";
export * from "./control-schema";
