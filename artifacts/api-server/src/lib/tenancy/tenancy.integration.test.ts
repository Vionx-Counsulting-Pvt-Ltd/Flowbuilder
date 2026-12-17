import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import express from "express";
import pino from "pino";
import { clerkClient } from "@clerk/express";
import pg from "pg";
import { eq, inArray } from "drizzle-orm";
import {
  companiesTable,
  controlDb,
  db,
  pool,
  runWithDatabase,
  tenantsTable,
  usersTable,
  userDirectoryTable,
  platformAuditEventsTable,
} from "@workspace/db";
import { createPlatformRouter, waitForProvisioning } from "../../routes/platform";
import { createFlowbuilderRouter } from "../../routes/flowbuilder";
import { createMemberMiddleware } from "../flowbuilder-auth";
import { closeAllCompanyDatabases, companyConnectionString, getCompany } from "./company-databases";
import { connectionStringFor, serverAdminUrl } from "./config";
import { decryptSecret, encryptSecret } from "./secrets";
import { forgetUserRouting, workspaceRouteFor } from "./workspace-routing";

process.env.TENANT_DB_SECRET_KEY ||= randomBytes(32).toString("base64");

test("company secrets round-trip and are not stored in plain text", () => {
  const sealed = encryptSecret("s3cret-value");
  assert.ok(!sealed.includes("s3cret-value"));
  assert.equal(decryptSecret(sealed), "s3cret-value");
  assert.notEqual(encryptSecret("s3cret-value"), sealed, "each encryption uses a fresh IV");
  const [version, iv, tag, body] = sealed.split(".");
  const tampered = [version, iv, tag, `${body.slice(0, -2)}AA`].join(".");
  assert.throws(() => decryptSecret(tampered));
});

test("platform admins create companies that each get their own database", async (t) => {
  const run = randomUUID().slice(0, 8);
  const slugs = [`acme-${run}`, `globex-${run}`];
  const invitations: Array<{ email: string; companyId: string }> = [];
  let isAdmin = true;

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.log = pino({ enabled: false }); next(); });
  app.use(createPlatformRouter({
    identify: async () => ({ clerkUserId: "platform-admin", isPlatformAdmin: isAdmin, name: "Pat Admin", email: "pat@example.invalid" }),
    invitations: {
      async send(input) { invitations.push(input); return `invite-${invitations.length}`; },
      async revoke() {},
    },
  }));
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (method: string, path: string, body?: unknown) => fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

  const createdIds: string[] = [];
  t.after(async () => {
    server.close();
    await closeAllCompanyDatabases();
    const companies = createdIds.length
      ? await controlDb.select().from(companiesTable).where(inArray(companiesTable.id, createdIds))
      : [];
    const admin = new pg.Client({ connectionString: serverAdminUrl() });
    await admin.connect();
    for (const company of companies) {
      await admin.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1", [company.databaseName]);
      await admin.query(`DROP DATABASE IF EXISTS "${company.databaseName}"`);
      await admin.query(`DROP ROLE IF EXISTS "${company.databaseRole}"`);
    }
    await admin.end();
    if (createdIds.length) {
      await controlDb.delete(platformAuditEventsTable).where(inArray(platformAuditEventsTable.companyId, createdIds));
      await controlDb.delete(companiesTable).where(inArray(companiesTable.id, createdIds));
    }
    await pool.end();
  });

  const companies = [];
  for (const [index, slug] of slugs.entries()) {
    const response = await call("POST", "/platform/companies", {
      name: `Company ${index} ${run}`,
      slug,
      adminName: `Admin ${index}`,
      adminEmail: `Admin${index}@Example.invalid`,
      plan: "professional",
      memberLimit: 50,
      requestLimit: 5000,
      branding: { logoUrl: null, primaryColor: "#397e63", customDomain: null },
    });
    assert.equal(response.status, 202, await response.clone().text());
    const created = (await response.json()) as any;
    createdIds.push(created.id);
    assert.equal(created.status, "provisioning");
    assert.equal(created.database.name, `fb_${slug.replace(/-/g, "_")}`);
    await waitForProvisioning(created.id);
    const ready = (await (await call("GET", `/platform/companies/${created.id}`)).json()) as any;
    assert.equal(ready.status, "active", ready.provisioningError ?? "");
    assert.equal(ready.invitationSent, true);
    assert.equal(ready.memberCount, 1);
    assert.equal(ready.requestCount, 0);
    assert.equal(ready.plan, "professional");
    assert.equal(ready.branding.primaryColor, "#397e63");
    companies.push(ready);
  }
  assert.deepEqual(invitations.map((invite) => invite.email), ["admin0@example.invalid", "admin1@example.invalid"]);
  assert.deepEqual(invitations.map((invite) => invite.companyId), companies.map((company) => company.id));

  // Each database holds exactly its own company, with the invited admin.
  const [acme, globex] = await Promise.all(companies.map(async (company) => (await getCompany(company.id))!));
  const acmeClient = new pg.Client({ connectionString: companyConnectionString(acme) });
  await acmeClient.connect();
  const tenants = await acmeClient.query("SELECT id, name, plan FROM flow_tenants");
  assert.deepEqual(tenants.rows.map((row) => row.id), [acme.id]);
  const admins = await acmeClient.query("SELECT email, status, clerk_invitation_id FROM flow_users");
  assert.deepEqual(admins.rows, [{ email: "admin0@example.invalid", status: "invited", clerk_invitation_id: "invite-1" }]);
  const owner = await acmeClient.query("SELECT tableowner FROM pg_tables WHERE tablename = 'flow_requests'");
  assert.equal(owner.rows[0].tableowner, acme.databaseRole);
  await acmeClient.end();

  // One company's role cannot open another company's database.
  const crossTenant = new pg.Client({
    connectionString: connectionStringFor({
      database: globex.databaseName,
      role: acme.databaseRole,
      password: decryptSecret(acme.databasePasswordEncrypted!),
    }),
  });
  await assert.rejects(crossTenant.connect(), /permission denied/);
  await crossTenant.end().catch(() => undefined);

  // The password is stored encrypted, never in plain text.
  assert.ok(acme.databasePasswordEncrypted?.startsWith("v1."));

  // Requests from a user invited to a company are served from its database.
  const invitedUser = `clerk-${run}`;
  const route = await workspaceRouteFor(invitedUser, async () => ({ publicMetadata: { flowbuilderTenantId: globex.id } }));
  assert.equal(route.kind, "company");
  if (route.kind !== "company") return;
  const seenTenants = await runWithDatabase(route.db, () => db.select({ id: tenantsTable.id }).from(tenantsTable));
  assert.deepEqual(seenTenants.map((row) => row.id), [globex.id]);
  const platformTenants = await db.select({ id: tenantsTable.id }).from(tenantsTable).where(eq(tenantsTable.id, globex.id));
  assert.equal(platformTenants.length, 0, "outside the request, db is the platform database");
  const globexMembers = await runWithDatabase(route.db, () => db.select({ email: usersTable.email }).from(usersTable));
  assert.deepEqual(globexMembers.map((row) => row.email), ["admin1@example.invalid"]);

  // Users with no company stay on the platform database.
  forgetUserRouting();
  const stranger = await workspaceRouteFor(`stranger-${run}`, async () => ({ publicMetadata: {} }));
  assert.equal(stranger.kind, "platform");
  await controlDb.delete(userDirectoryTable).where(eq(userDirectoryTable.clerkUserId, invitedUser));

  // End to end: the invited admin signs in for the first time and lands in
  // their company's workspace; someone without an invitation gets no workspace.
  const joiner = `joiner-${run}`;
  t.mock.method(clerkClient.users, "getUser", async (id: string) => ({
    id,
    publicMetadata: id === joiner ? { flowbuilderTenantId: globex.id } : {},
    primaryEmailAddress: { emailAddress: id === joiner ? "admin1@example.invalid" : "nobody@example.invalid" },
    firstName: "Grace",
    lastName: id === joiner ? "Globex" : "Nobody",
  }));
  const workspaceApp = express();
  workspaceApp.use(express.json());
  workspaceApp.use((req, _res, next) => { req.log = pino({ enabled: false }); next(); });
  workspaceApp.use(createFlowbuilderRouter(createMemberMiddleware((req) => (req.headers["x-user"] as string) ?? null)));
  const workspaceServer = workspaceApp.listen(0);
  await new Promise<void>((resolve) => workspaceServer.once("listening", resolve));
  const workspaceBase = `http://127.0.0.1:${(workspaceServer.address() as AddressInfo).port}`;
  try {
    const me = await fetch(`${workspaceBase}/me`, { headers: { "x-user": joiner } });
    assert.equal(me.status, 200, await me.clone().text());
    const meBody = (await me.json()) as any;
    assert.equal(meBody.tenantId, globex.id);
    assert.equal(meBody.roleName, "Company Admin");
    assert.equal(meBody.name, "Grace Globex");
    const [directoryEntry] = await controlDb.select().from(userDirectoryTable).where(eq(userDirectoryTable.clerkUserId, joiner));
    assert.equal(directoryEntry?.companyId, globex.id);
    const [joined] = await runWithDatabase(route.db, () => db.select().from(usersTable).where(eq(usersTable.clerkUserId, joiner)));
    assert.equal(joined?.status, "active");

    const workflows = await fetch(`${workspaceBase}/workflows`, { headers: { "x-user": joiner } });
    assert.equal(workflows.status, 200);

    const noWorkspace = await fetch(`${workspaceBase}/me`, { headers: { "x-user": `nobody-${run}` } });
    assert.equal(noWorkspace.status, 403);
    assert.equal(((await noWorkspace.json()) as any).code, "no_workspace");
  } finally {
    workspaceServer.close();
    await controlDb.delete(userDirectoryTable).where(eq(userDirectoryTable.clerkUserId, joiner));
  }

  // Updates go to the company database; suspension blocks its users.
  const updated = (await (await call("PATCH", `/platform/companies/${globex.id}`, { name: `Globex renamed ${run}`, memberLimit: 75 })).json()) as any;
  assert.equal(updated.name, `Globex renamed ${run}`);
  assert.equal(updated.memberLimit, 75);
  const suspended = (await (await call("PATCH", `/platform/companies/${globex.id}`, { status: "suspended" })).json()) as any;
  assert.equal(suspended.status, "suspended");
  forgetUserRouting();
  const blocked = await workspaceRouteFor(invitedUser, async () => ({ publicMetadata: { flowbuilderTenantId: globex.id } }));
  assert.equal(blocked.kind, "blocked");
  assert.equal(blocked.kind === "blocked" && blocked.code, "company_suspended");

  // Short names are unique and some are reserved.
  const duplicate = await call("POST", "/platform/companies", {
    name: "Duplicate", slug: slugs[0], adminName: "Dup Admin", adminEmail: "dup@example.invalid",
    plan: "starter", memberLimit: 5, requestLimit: 10,
  });
  assert.equal(duplicate.status, 409);
  const reserved = await call("POST", "/platform/companies", {
    name: "Platform", slug: "platform", adminName: "Res Admin", adminEmail: "res@example.invalid",
    plan: "starter", memberLimit: 5, requestLimit: 10,
  });
  assert.equal(reserved.status, 400);

  const events = (await (await call("GET", "/platform/audit-events")).json()) as any;
  assert.ok(events.some((event: { action: string; companyId: string }) => event.action === "Company database provisioned" && event.companyId === acme.id));

  // Only platform administrators reach the platform API.
  isAdmin = false;
  assert.equal((await call("GET", "/platform/companies")).status, 403);
  const session = (await (await call("GET", "/platform/session")).json()) as any;
  assert.equal(session.isPlatformAdmin, false);
});
