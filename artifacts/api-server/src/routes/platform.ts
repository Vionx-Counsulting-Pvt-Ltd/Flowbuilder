import { clerkClient, getAuth } from "@clerk/express";
import { and, count, desc, eq, sql } from "drizzle-orm";
import {
  companiesTable,
  controlDb,
  platformAuditEventsTable,
  requestsTable,
  tenantsTable,
  usersTable,
  type CompanySeedSettings,
} from "@workspace/db";
import {
  CreatePlatformCompanyBody,
  CreatePlatformCompanyResponse,
  GetPlatformCompanyParams,
  GetPlatformCompanyResponse,
  GetPlatformSessionResponse,
  ListPlatformAuditEventsResponse,
  ListPlatformCompaniesResponse,
  ResendPlatformCompanyInvitationResponse,
  RetryPlatformCompanyProvisioningResponse,
  UpdatePlatformCompanyBody,
  UpdatePlatformCompanyResponse,
} from "@workspace/api-zod";
import { Router, type IRouter, type Request, type Response } from "express";
import { invitationRedirectUrl } from "../lib/invitation-redirect";
import { logger } from "../lib/logger";
import {
  closeCompanyDatabase,
  companyDatabase,
  forgetCompany,
  type Company,
} from "../lib/tenancy/company-databases";
import { platformAdminProfile, type PlatformAdminProfile } from "../lib/tenancy/platform-admin";
import {
  databaseNamesFor,
  databaseNamesTaken,
  provisionCompanyDatabase,
  slugify,
  slugProblem,
} from "../lib/tenancy/provisioning";
import { TenancyConfigError } from "../lib/tenancy/secrets";

// The platform administration API: companies and their databases. It is
// separate from the workspace API and needs no company membership, only the
// flowbuilderPlatformAdmin flag on the Clerk user.

export type InvitationSender = {
  send(input: { email: string; companyId: string; redirectUrl?: string }): Promise<string>;
  revoke(invitationId: string): Promise<void>;
};

export type PlatformRouterOptions = {
  // Who is signed in, and whether they are a platform administrator.
  identify?: (req: Request) => Promise<PlatformAdminProfile | null>;
  invitations?: InvitationSender;
};

const clerkInvitations: InvitationSender = {
  async send({ email, companyId, redirectUrl }) {
    const invitation = await clerkClient.invitations.createInvitation({
      emailAddress: email,
      notify: true,
      publicMetadata: { flowbuilderTenantId: companyId },
      ...(redirectUrl ? { redirectUrl } : {}),
    });
    return invitation.id;
  },
  async revoke(invitationId) {
    await clerkClient.invitations.revokeInvitation(invitationId);
  },
};

async function identifyFromClerk(req: Request): Promise<PlatformAdminProfile | null> {
  const auth = getAuth(req);
  return auth.userId ? platformAdminProfile(auth.userId) : null;
}

// ---------------------------------------------------------------------------
// Background provisioning. Creating a database and applying the schema takes
// a few seconds, longer than a request should wait, so the API answers 202
// and the console polls the company's status.

const provisioningJobs = new Map<string, Promise<void>>();
const STALLED_AFTER_MS = 10 * 60_000;

export function waitForProvisioning(companyId: string): Promise<void> {
  return provisioningJobs.get(companyId) ?? Promise.resolve();
}

async function loadCompany(companyId: string): Promise<Company | null> {
  const [company] = await controlDb
    .select()
    .from(companiesTable)
    .where(eq(companiesTable.id, companyId))
    .limit(1);
  return company ?? null;
}

async function recordPlatformAudit(input: {
  companyId: string | null;
  actor: PlatformAdminProfile | null;
  action: string;
  detail?: string | null;
}): Promise<void> {
  await controlDb.insert(platformAuditEventsTable).values({
    id: crypto.randomUUID(),
    companyId: input.companyId,
    actorClerkUserId: input.actor?.clerkUserId ?? null,
    actorEmail: input.actor?.email ?? null,
    action: input.action,
    detail: input.detail ?? null,
  });
}

function errorMessage(error: unknown): string {
  if (error instanceof TenancyConfigError) return error.message;
  if (error instanceof Error && error.message) return error.message.slice(0, 500);
  return "Unknown error";
}

function startProvisioning(
  companyId: string,
  actor: PlatformAdminProfile,
  invitations: InvitationSender,
  redirectUrl: string | undefined,
): void {
  if (provisioningJobs.has(companyId)) return;
  const job = (async () => {
    const company = await loadCompany(companyId);
    if (!company) return;
    try {
      await provisionCompanyDatabase(company);
    } catch (error) {
      logger.error({ error, companyId }, "Company database provisioning failed");
      await controlDb
        .update(companiesTable)
        .set({ status: "failed", provisioningError: errorMessage(error), updatedAt: new Date() })
        .where(eq(companiesTable.id, companyId));
      await recordPlatformAudit({ companyId, actor, action: "Database provisioning failed", detail: errorMessage(error) });
      return;
    }

    // Reload: provisioning stored the database credentials.
    const provisioned = (await loadCompany(companyId))!;
    let invitationProblem: string | null = null;
    if (!provisioned.adminInvitationId) {
      try {
        const invitationId = await invitations.send({ email: company.adminEmail, companyId, redirectUrl });
        await controlDb
          .update(companiesTable)
          .set({ adminInvitationId: invitationId })
          .where(eq(companiesTable.id, companyId));
        await setAdminInvitationInCompany(provisioned, invitationId);
      } catch (error) {
        logger.warn({ error, companyId }, "Unable to invite a company's first admin");
        invitationProblem = "The database is ready, but the admin invitation could not be sent. Check that this email is available in Clerk, then resend the invitation.";
      }
    }

    await controlDb
      .update(companiesTable)
      .set({
        status: "active",
        provisionedAt: company.provisionedAt ?? new Date(),
        provisioningError: invitationProblem,
        updatedAt: new Date(),
      })
      .where(eq(companiesTable.id, companyId));
    forgetCompany(companyId);
    await recordPlatformAudit({
      companyId,
      actor,
      action: "Company database provisioned",
      detail: `Database ${company.databaseName}${invitationProblem ? "; admin invitation not sent" : `; invitation sent to ${company.adminEmail}`}`,
    });
  })()
    .catch((error) => logger.error({ error, companyId }, "Company provisioning job failed"))
    .finally(() => provisioningJobs.delete(companyId));
  provisioningJobs.set(companyId, job);
}

async function setAdminInvitationInCompany(company: Company, invitationId: string): Promise<void> {
  const database = await companyDatabase(company);
  await database
    .update(usersTable)
    .set({ clerkInvitationId: invitationId, updatedAt: new Date() })
    .where(and(eq(usersTable.tenantId, company.id), eq(usersTable.email, company.adminEmail), eq(usersTable.status, "invited")));
}

// ---------------------------------------------------------------------------
// Responses

function hasDatabase(company: Company): boolean {
  return company.provisionedAt !== null && (company.status === "active" || company.status === "suspended");
}

async function companyResponse(company: Company) {
  let settings: CompanySeedSettings = company.initialSettings;
  let name = company.name;
  let memberCount: number | null = null;
  let requestCount: number | null = null;
  if (hasDatabase(company)) {
    try {
      const database = await companyDatabase(company);
      const [[tenant], [members], [requests]] = await Promise.all([
        database.select().from(tenantsTable).where(eq(tenantsTable.id, company.id)).limit(1),
        database.select({ value: count() }).from(usersTable).where(eq(usersTable.tenantId, company.id)),
        database.select({ value: count() }).from(requestsTable).where(eq(requestsTable.tenantId, company.id)),
      ]);
      if (tenant) {
        name = tenant.name;
        settings = {
          plan: tenant.plan as CompanySeedSettings["plan"],
          memberLimit: tenant.memberLimit,
          requestLimit: tenant.requestLimit,
          logoUrl: tenant.logoUrl,
          primaryColor: tenant.primaryColor,
          customDomain: tenant.customDomain,
        };
      }
      memberCount = members?.value ?? 0;
      requestCount = requests?.value ?? 0;
    } catch (error) {
      logger.warn({ error, companyId: company.id }, "Unable to read a company database for its usage");
    }
  }
  return {
    id: company.id,
    name,
    slug: company.slug,
    status: company.status,
    adminName: company.adminName,
    adminEmail: company.adminEmail,
    plan: settings.plan,
    memberLimit: settings.memberLimit,
    requestLimit: settings.requestLimit,
    memberCount,
    requestCount,
    branding: {
      logoUrl: settings.logoUrl,
      primaryColor: settings.primaryColor,
      customDomain: settings.customDomain,
    },
    database: { name: company.databaseName, role: company.databaseRole },
    provisioningError: company.provisioningError,
    invitationSent: company.adminInvitationId !== null,
    createdAt: company.createdAt,
    provisionedAt: company.provisionedAt,
  };
}

async function mapLimited<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await fn(items[index]);
      }
    }),
  );
  return results;
}

// ---------------------------------------------------------------------------
// Validation shared by create and update

type BrandingInput = { logoUrl?: string | null; primaryColor?: string | null; customDomain?: string | null } | undefined;

function brandingProblem(branding: BrandingInput): string | null {
  if (!branding) return null;
  if (branding.logoUrl) {
    try {
      if (new URL(branding.logoUrl).protocol !== "https:") return "Use a complete https:// logo URL.";
    } catch {
      return "Use a complete https:// logo URL.";
    }
  }
  if (branding.primaryColor && !/^#[0-9a-fA-F]{6}$/.test(branding.primaryColor)) {
    return "Use a six-digit hex brand color, such as #397e63.";
  }
  if (branding.customDomain && !/^(?=.{1,253}$)([a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}$/.test(branding.customDomain)) {
    return "Enter a custom domain such as approvals.company.com.";
  }
  return null;
}

function safeRedirectUrl(req: Request): string | undefined {
  try {
    return invitationRedirectUrl(req);
  } catch {
    return undefined;
  }
}

function admin(res: Response): PlatformAdminProfile {
  return res.locals.platformAdmin as PlatformAdminProfile;
}

export function createPlatformRouter(options: PlatformRouterOptions = {}): IRouter {
  const identify = options.identify ?? identifyFromClerk;
  const invitations = options.invitations ?? clerkInvitations;
  const router: IRouter = Router();

  router.get("/platform/session", async (req, res): Promise<void> => {
    const profile = await identify(req);
    if (!profile) {
      res.status(401).json({ error: "Sign in to continue." });
      return;
    }
    res.json(
      GetPlatformSessionResponse.parse({
        isPlatformAdmin: profile.isPlatformAdmin,
        name: profile.name,
        email: profile.email,
      }),
    );
  });

  router.use("/platform", async (req, res, next): Promise<void> => {
    const profile = await identify(req);
    if (!profile) {
      res.status(401).json({ error: "Sign in to continue." });
      return;
    }
    if (!profile.isPlatformAdmin) {
      res.status(403).json({ error: "Platform administrator access is required." });
      return;
    }
    res.locals.platformAdmin = profile;
    next();
  });

  router.get("/platform/companies", async (_req, res): Promise<void> => {
    const companies = await controlDb
      .select()
      .from(companiesTable)
      .orderBy(desc(companiesTable.createdAt))
      .limit(2000);
    res.json(ListPlatformCompaniesResponse.parse(await mapLimited(companies, 8, companyResponse)));
  });

  router.post("/platform/companies", async (req, res): Promise<void> => {
    const parsed = CreatePlatformCompanyBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const input = parsed.data;
    const problem = brandingProblem(input.branding);
    if (problem) {
      res.status(400).json({ error: problem });
      return;
    }
    const slug = (input.slug?.trim().toLowerCase() || slugify(input.name)).replace(/^-+|-+$/g, "");
    const slugError = slugProblem(slug);
    if (slugError) {
      res.status(400).json({ error: `Short name: ${slugError}` });
      return;
    }
    const names = databaseNamesFor(slug);
    const [existing] = await controlDb
      .select({ id: companiesTable.id })
      .from(companiesTable)
      .where(eq(companiesTable.slug, slug))
      .limit(1);
    if (existing || (await databaseNamesTaken(names))) {
      res.status(409).json({ error: `The short name "${slug}" is already in use. Choose another.` });
      return;
    }

    const actor = admin(res);
    const companyId = crypto.randomUUID();
    try {
      await controlDb.insert(companiesTable).values({
        id: companyId,
        name: input.name.trim(),
        slug,
        status: "provisioning",
        adminName: input.adminName.trim(),
        adminEmail: input.adminEmail.trim().toLowerCase(),
        initialSettings: {
          plan: input.plan,
          memberLimit: input.memberLimit,
          requestLimit: input.requestLimit,
          logoUrl: input.branding?.logoUrl ?? null,
          primaryColor: input.branding?.primaryColor ?? null,
          customDomain: input.branding?.customDomain?.toLowerCase() ?? null,
        },
        ...names,
        createdByClerkUserId: actor.clerkUserId,
      });
    } catch (error) {
      if ((error as { code?: string; cause?: { code?: string } }).code === "23505" ||
          (error as { cause?: { code?: string } }).cause?.code === "23505") {
        res.status(409).json({ error: `The short name "${slug}" is already in use. Choose another.` });
        return;
      }
      throw error;
    }
    await recordPlatformAudit({ companyId, actor, action: "Company created", detail: `${input.name.trim()} (${slug})` });
    startProvisioning(companyId, actor, invitations, safeRedirectUrl(req));
    const company = await loadCompany(companyId);
    res.status(202).json(CreatePlatformCompanyResponse.parse(await companyResponse(company!)));
  });

  router.get("/platform/companies/:companyId", async (req, res): Promise<void> => {
    const params = GetPlatformCompanyParams.safeParse(req.params);
    const company = params.success ? await loadCompany(params.data.companyId) : null;
    if (!company) {
      res.status(404).json({ error: "Company not found." });
      return;
    }
    res.json(GetPlatformCompanyResponse.parse(await companyResponse(company)));
  });

  router.patch("/platform/companies/:companyId", async (req, res): Promise<void> => {
    const params = GetPlatformCompanyParams.safeParse(req.params);
    const parsed = UpdatePlatformCompanyBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const company = params.success ? await loadCompany(params.data.companyId) : null;
    if (!company) {
      res.status(404).json({ error: "Company not found." });
      return;
    }
    const update = parsed.data;
    const problem = brandingProblem(update.branding);
    if (problem) {
      res.status(400).json({ error: problem });
      return;
    }
    if (update.status && !hasDatabase(company)) {
      res.status(409).json({ error: "Only a company whose database is ready can be suspended or reactivated." });
      return;
    }

    const actor = admin(res);
    const name = update.name?.trim();
    const settingsChange: Partial<CompanySeedSettings> = {
      ...(update.plan === undefined ? {} : { plan: update.plan }),
      ...(update.memberLimit === undefined ? {} : { memberLimit: update.memberLimit }),
      ...(update.requestLimit === undefined ? {} : { requestLimit: update.requestLimit }),
      ...(update.branding === undefined
        ? {}
        : {
            logoUrl: update.branding.logoUrl ?? null,
            primaryColor: update.branding.primaryColor ?? null,
            customDomain: update.branding.customDomain?.toLowerCase() ?? null,
          }),
    };

    if (hasDatabase(company) && (name || Object.keys(settingsChange).length)) {
      const database = await companyDatabase(company);
      await database
        .update(tenantsTable)
        .set({ ...(name ? { name } : {}), ...settingsChange })
        .where(eq(tenantsTable.id, company.id));
    }
    await controlDb
      .update(companiesTable)
      .set({
        ...(name ? { name } : {}),
        ...(update.status ? { status: update.status } : {}),
        // Not provisioned yet: the seed settings are what provisioning uses.
        ...(!hasDatabase(company) && Object.keys(settingsChange).length
          ? { initialSettings: { ...company.initialSettings, ...settingsChange } }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(companiesTable.id, company.id));
    forgetCompany(company.id);
    if (update.status === "suspended") await closeCompanyDatabase(company.id);

    const changes = [
      name && name !== company.name ? "name" : null,
      Object.keys(settingsChange).length ? "plan, limits or branding" : null,
      update.status && update.status !== company.status ? (update.status === "suspended" ? "suspended" : "reactivated") : null,
    ].filter(Boolean);
    if (changes.length) {
      await recordPlatformAudit({ companyId: company.id, actor, action: "Company updated", detail: changes.join(", ") });
    }
    res.json(UpdatePlatformCompanyResponse.parse(await companyResponse((await loadCompany(company.id))!)));
  });

  router.post("/platform/companies/:companyId/retry-provisioning", async (req, res): Promise<void> => {
    const params = GetPlatformCompanyParams.safeParse(req.params);
    const company = params.success ? await loadCompany(params.data.companyId) : null;
    if (!company) {
      res.status(404).json({ error: "Company not found." });
      return;
    }
    const stalled = company.status === "provisioning" &&
      Date.now() - company.updatedAt.getTime() > STALLED_AFTER_MS &&
      !provisioningJobs.has(company.id);
    if (company.status !== "failed" && !stalled) {
      res.status(409).json({ error: "Provisioning can be retried only after it fails or stalls." });
      return;
    }
    await controlDb
      .update(companiesTable)
      .set({ status: "provisioning", provisioningError: null, updatedAt: new Date() })
      .where(eq(companiesTable.id, company.id));
    const actor = admin(res);
    await recordPlatformAudit({ companyId: company.id, actor, action: "Provisioning retried" });
    startProvisioning(company.id, actor, invitations, safeRedirectUrl(req));
    res.status(202).json(RetryPlatformCompanyProvisioningResponse.parse(await companyResponse((await loadCompany(company.id))!)));
  });

  router.post("/platform/companies/:companyId/resend-invitation", async (req, res): Promise<void> => {
    const params = GetPlatformCompanyParams.safeParse(req.params);
    const company = params.success ? await loadCompany(params.data.companyId) : null;
    if (!company) {
      res.status(404).json({ error: "Company not found." });
      return;
    }
    if (!hasDatabase(company)) {
      res.status(409).json({ error: "The invitation is sent once the company's database is ready." });
      return;
    }
    const database = await companyDatabase(company);
    const [adminUser] = await database
      .select({ status: usersTable.status })
      .from(usersTable)
      .where(and(eq(usersTable.tenantId, company.id), sql`lower(${usersTable.email}) = ${company.adminEmail}`))
      .limit(1);
    if (adminUser && adminUser.status !== "invited") {
      res.status(409).json({ error: `${company.adminEmail} has already joined.` });
      return;
    }
    if (company.adminInvitationId) {
      try {
        await invitations.revoke(company.adminInvitationId);
      } catch (error) {
        req.log.info({ error }, "Previous admin invitation could not be revoked (it may have been used or expired)");
      }
    }
    let invitationId: string;
    try {
      invitationId = await invitations.send({ email: company.adminEmail, companyId: company.id, redirectUrl: safeRedirectUrl(req) });
    } catch (error) {
      req.log.warn({ error, companyId: company.id }, "Unable to resend a company admin invitation");
      res.status(409).json({ error: "The invitation could not be sent. Check that this email is available in Clerk." });
      return;
    }
    await controlDb
      .update(companiesTable)
      .set({ adminInvitationId: invitationId, provisioningError: null, updatedAt: new Date() })
      .where(eq(companiesTable.id, company.id));
    await setAdminInvitationInCompany(company, invitationId);
    await recordPlatformAudit({ companyId: company.id, actor: admin(res), action: "Admin invitation sent", detail: company.adminEmail });
    res.json(ResendPlatformCompanyInvitationResponse.parse(await companyResponse((await loadCompany(company.id))!)));
  });

  router.get("/platform/audit-events", async (_req, res): Promise<void> => {
    const events = await controlDb
      .select({ event: platformAuditEventsTable, companyName: companiesTable.name })
      .from(platformAuditEventsTable)
      .leftJoin(companiesTable, eq(platformAuditEventsTable.companyId, companiesTable.id))
      .orderBy(desc(platformAuditEventsTable.createdAt))
      .limit(100);
    res.json(
      ListPlatformAuditEventsResponse.parse(
        events.map(({ event, companyName }) => ({
          id: event.id,
          companyId: event.companyId,
          companyName,
          actorEmail: event.actorEmail,
          action: event.action,
          detail: event.detail,
          createdAt: event.createdAt,
        })),
      ),
    );
  });

  return router;
}

export default createPlatformRouter();
