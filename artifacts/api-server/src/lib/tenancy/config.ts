import { existsSync } from "node:fs";
import path from "node:path";

// Where company databases live. By default, on the same PostgreSQL server as
// the platform database (DATABASE_URL).
//
//  - TENANT_DATABASE_URL: base connection string for company connections at
//    run time. Its host, port and parameters (sslmode, ...) are used with each
//    company's own role and database. On Neon, use the pooled string.
//  - TENANT_DATABASE_ADMIN_URL: owner connection string used to create
//    company roles and databases. On Neon, use the direct (non-pooled) string.
function firstSet(...names: string[]): string {
  for (const name of names) {
    const value = process.env[name]?.trim();
    if (value) return value;
  }
  throw new Error("DATABASE_URL must be set.");
}

export function serverAdminUrl(): string {
  return firstSet("TENANT_DATABASE_ADMIN_URL", "TENANT_DATABASE_URL", "DATABASE_URL");
}

function runtimeBaseUrl(): string {
  return firstSet("TENANT_DATABASE_URL", "DATABASE_URL");
}

export function connectionStringFor(input: {
  database: string;
  role?: string;
  password?: string;
  // Connect with the administrator's credentials instead of a company role.
  asAdmin?: boolean;
}): string {
  const url = new URL(input.asAdmin ? serverAdminUrl() : runtimeBaseUrl());
  if (input.role !== undefined) url.username = encodeURIComponent(input.role);
  if (input.password !== undefined) url.password = encodeURIComponent(input.password);
  url.pathname = `/${encodeURIComponent(input.database)}`;
  return url.toString();
}

function positiveInt(name: string, fallback: number): number {
  const value = Number(process.env[name]?.trim() || fallback);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

// Connections each API task keeps per company database.
export const companyPoolMax = () => positiveInt("TENANT_PG_POOL_MAX", 5);

// Where the workspace (flow_*) migrations are. The Docker image copies them
// to /app/migrations; in the repository they are lib/db/drizzle.
export function workspaceMigrationsDir(): string {
  const candidates = [
    process.env.TENANT_MIGRATIONS_DIR,
    path.resolve(process.cwd(), "migrations"),
    path.resolve(process.cwd(), "lib/db/drizzle"),
    path.resolve(process.cwd(), "../../lib/db/drizzle"),
  ].filter((candidate): candidate is string => Boolean(candidate));
  const found = candidates.find((candidate) => existsSync(path.join(candidate, "meta", "_journal.json")));
  if (!found) {
    throw new Error(
      `Workspace migrations were not found (looked in ${candidates.join(", ")}). Set TENANT_MIGRATIONS_DIR.`,
    );
  }
  return found;
}

// Users who sign in without an invitation get their own starter workspace in
// the platform database only when this is "true". For the SaaS setup, keep it
// off: platform administrators create companies.
export const selfServiceWorkspacesAllowed = () =>
  process.env.ALLOW_SELF_SERVICE_WORKSPACES?.trim().toLowerCase() === "true";
