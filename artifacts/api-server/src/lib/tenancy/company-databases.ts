import { eq } from "drizzle-orm";
import {
  companiesTable,
  controlDb,
  createDatabase,
  defaultDb,
  runWithDatabase,
  type Database,
} from "@workspace/db";
import type pg from "pg";
import { companyPoolMax, connectionStringFor } from "./config";
import { migrateWorkspaceDatabase } from "./migrations";
import { decryptSecret } from "./secrets";

export type Company = typeof companiesTable.$inferSelect;

// ---------------------------------------------------------------------------
// Company registry (platform database), with a short cache: the registry is
// read on every request to route it, and changes rarely.

const COMPANY_CACHE_MS = 30_000;
const companyCache = new Map<string, { company: Company | null; at: number }>();

export async function getCompany(companyId: string): Promise<Company | null> {
  const cached = companyCache.get(companyId);
  if (cached && Date.now() - cached.at < COMPANY_CACHE_MS) return cached.company;
  const [company] = await controlDb
    .select()
    .from(companiesTable)
    .where(eq(companiesTable.id, companyId))
    .limit(1);
  companyCache.set(companyId, { company: company ?? null, at: Date.now() });
  return company ?? null;
}

export function forgetCompany(companyId: string): void {
  companyCache.delete(companyId);
}

export function companyConnectionString(company: Company): string {
  if (!company.databasePasswordEncrypted) {
    throw new Error(`Company ${company.id} has no database credentials yet.`);
  }
  return connectionStringFor({
    database: company.databaseName,
    role: company.databaseRole,
    password: decryptSecret(company.databasePasswordEncrypted),
  });
}

// ---------------------------------------------------------------------------
// Connection pools, one per company database, opened on first use and closed
// when idle. The first use in each process also applies pending workspace
// migrations, so a deploy with a new migration upgrades every company
// database as its users return.

type PoolEntry = {
  db: Database;
  pool: pg.Pool;
  ready: Promise<void>;
  lastUsed: number;
};

const pools = new Map<string, PoolEntry>();
const POOL_IDLE_CLOSE_MS = 15 * 60_000;

export async function companyDatabase(company: Company): Promise<Database> {
  let entry = pools.get(company.id);
  if (!entry) {
    const connectionString = companyConnectionString(company);
    const created = createDatabase(
      connectionString,
      { max: companyPoolMax(), idleTimeoutMillis: 30_000, connectionTimeoutMillis: 10_000 },
      `company ${company.slug}`,
    );
    const newEntry: PoolEntry = {
      ...created,
      lastUsed: Date.now(),
      ready: migrateWorkspaceDatabase(connectionString).then(() => undefined),
    };
    newEntry.ready.catch(() => {
      if (pools.get(company.id) === newEntry) pools.delete(company.id);
      void created.pool.end().catch(() => undefined);
    });
    pools.set(company.id, newEntry);
    entry = newEntry;
  }
  entry.lastUsed = Date.now();
  await entry.ready;
  return entry.db;
}

export async function closeCompanyDatabase(companyId: string): Promise<void> {
  const entry = pools.get(companyId);
  if (!entry) return;
  pools.delete(companyId);
  await entry.pool.end().catch(() => undefined);
}

export async function closeAllCompanyDatabases(): Promise<void> {
  await Promise.all([...pools.keys()].map(closeCompanyDatabase));
}

const idleSweep = setInterval(() => {
  const cutoff = Date.now() - POOL_IDLE_CLOSE_MS;
  for (const [companyId, entry] of pools) {
    if (entry.lastUsed < cutoff) void closeCompanyDatabase(companyId);
  }
}, 5 * 60_000);
idleSweep.unref();

// Runs fn once against the platform database (workspaces created before
// database-per-company) and once inside each active company database, with
// `db` bound accordingly. A failure in one database does not stop the rest.
export async function forEachWorkspaceDatabase(
  fn: (scope: { companyId: string | null }) => Promise<void>,
  onError: (error: unknown, companyId: string | null) => void,
): Promise<void> {
  try {
    await runWithDatabase(defaultDb, () => fn({ companyId: null }));
  } catch (error) {
    onError(error, null);
  }
  const companies = await controlDb
    .select()
    .from(companiesTable)
    .where(eq(companiesTable.status, "active"));
  for (const company of companies) {
    try {
      const database = await companyDatabase(company);
      await runWithDatabase(database, () => fn({ companyId: company.id }));
    } catch (error) {
      onError(error, company.id);
    }
  }
}
