import { eq } from "drizzle-orm";
import {
  auditEventsTable,
  companiesTable,
  controlDb,
  createDatabase,
  rolesTable,
  tenantsTable,
  usersTable,
} from "@workspace/db";
import pg from "pg";
import { defaultRoleDefinitions } from "../flowbuilder-auth";
import { connectionStringFor, serverAdminUrl } from "./config";
import { closeCompanyDatabase, forgetCompany, type Company } from "./company-databases";
import { migrateWorkspaceDatabase } from "./migrations";
import { decryptSecret, encryptSecret, generateDatabasePassword } from "./secrets";

const RESERVED_SLUGS = new Set(["admin", "api", "app", "platform", "www", "postgres", "template", "flowbuilder"]);
const IDENTIFIER = /^[a-z][a-z0-9_]{0,62}$/;

export function slugify(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
}

export function slugProblem(slug: string): string | null {
  if (!/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(slug)) {
    return "Use 1–40 lowercase letters, numbers, or hyphens, starting and ending with a letter or number.";
  }
  if (RESERVED_SLUGS.has(slug)) return `"${slug}" is reserved. Choose another short name.`;
  return null;
}

// Database and role names are derived from the slug, so they are readable in
// the database console: slug "acme-corp" → database fb_acme_corp, role
// fb_acme_corp_app.
export function databaseNamesFor(slug: string): { databaseName: string; databaseRole: string } {
  const base = `fb_${slug.replace(/-/g, "_")}`;
  return { databaseName: base, databaseRole: `${base}_app` };
}

function quoteIdentifier(name: string): string {
  if (!IDENTIFIER.test(name)) throw new Error(`Refusing unsafe database identifier "${name}".`);
  return `"${name}"`;
}

function quoteLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

async function withClient<T>(connectionString: string, fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

// True when a database or role with one of these names already exists on the
// server, so a new company would collide with it.
export async function databaseNamesTaken(names: { databaseName: string; databaseRole: string }): Promise<boolean> {
  return withClient(serverAdminUrl(), async (admin) => {
    const { rows } = await admin.query(
      `SELECT 1 FROM pg_database WHERE datname = $1
       UNION ALL SELECT 1 FROM pg_roles WHERE rolname = $2`,
      [names.databaseName, names.databaseRole],
    );
    return rows.length > 0;
  });
}

// Creates (or repairs) the company's login role and database, applies the
// workspace schema, and seeds the workspace: the tenant row (id = company id),
// the default roles and the invited first admin. Every step can be re-run, so
// a failed attempt is retried by calling this again.
export async function provisionCompanyDatabase(company: Company): Promise<void> {
  const role = quoteIdentifier(company.databaseRole);
  const database = quoteIdentifier(company.databaseName);
  const password = company.databasePasswordEncrypted
    ? decryptSecret(company.databasePasswordEncrypted)
    : generateDatabasePassword();

  await withClient(serverAdminUrl(), async (admin) => {
    const roleExists = await admin.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [company.databaseRole]);
    await admin.query(
      `${roleExists.rows.length ? "ALTER" : "CREATE"} ROLE ${role} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD ${quoteLiteral(password)}`,
    );
    if (!company.databasePasswordEncrypted) {
      await controlDb
        .update(companiesTable)
        .set({ databasePasswordEncrypted: encryptSecret(password), updatedAt: new Date() })
        .where(eq(companiesTable.id, company.id));
    }
    const databaseExists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [company.databaseName]);
    if (!databaseExists.rows.length) await admin.query(`CREATE DATABASE ${database}`);
    // Only this company's role may connect to its database.
    await admin.query(`REVOKE ALL ON DATABASE ${database} FROM PUBLIC`);
    await admin.query(`GRANT CONNECT, CREATE, TEMPORARY ON DATABASE ${database} TO ${role}`);
  });

  await withClient(connectionStringFor({ database: company.databaseName, asAdmin: true }), async (admin) => {
    await admin.query(`GRANT USAGE, CREATE ON SCHEMA public TO ${role}`);
  });

  // The schema is created as the company role, so it owns its tables.
  const companyUrl = connectionStringFor({
    database: company.databaseName,
    role: company.databaseRole,
    password,
  });
  await migrateWorkspaceDatabase(companyUrl);
  await seedWorkspace(companyUrl, company);
  await closeCompanyDatabase(company.id);
  forgetCompany(company.id);
}

async function seedWorkspace(connectionString: string, company: Company): Promise<void> {
  const { db, pool } = createDatabase(connectionString, { max: 1 }, `seed ${company.slug}`);
  try {
    await db.transaction(async (tx) => {
      const [existing] = await tx
        .select({ id: tenantsTable.id })
        .from(tenantsTable)
        .where(eq(tenantsTable.id, company.id))
        .limit(1);
      if (existing) return;
      const settings = company.initialSettings;
      const roleIds = new Map(defaultRoleDefinitions.map((role) => [role.name, crypto.randomUUID()]));
      await tx.insert(tenantsTable).values({
        id: company.id,
        name: company.name,
        plan: settings.plan,
        memberLimit: settings.memberLimit,
        requestLimit: settings.requestLimit,
        logoUrl: settings.logoUrl,
        primaryColor: settings.primaryColor,
        customDomain: settings.customDomain,
      });
      await tx.insert(rolesTable).values(
        defaultRoleDefinitions.map((role) => ({
          id: roleIds.get(role.name)!,
          tenantId: company.id,
          name: role.name,
          description: role.description,
          permissions: [...role.permissions],
          isDefault: true,
        })),
      );
      await tx.insert(usersTable).values({
        id: crypto.randomUUID(),
        tenantId: company.id,
        email: company.adminEmail,
        name: company.adminName,
        roleId: roleIds.get("Company Admin")!,
        status: "invited",
        clerkInvitationId: company.adminInvitationId,
      });
      await tx.insert(auditEventsTable).values({
        tenantId: company.id,
        entityType: "workspace",
        entityId: company.id,
        action: "Company workspace provisioned",
      });
    });
  } finally {
    await pool.end().catch(() => undefined);
  }
}
