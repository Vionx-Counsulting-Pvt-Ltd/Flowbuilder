import { clerkClient } from "@clerk/express";
import { eq, sql } from "drizzle-orm";
import { controlDb, userDirectoryTable, type Database } from "@workspace/db";
import { companyDatabase, getCompany, type Company } from "./company-databases";

// Decides which database serves a signed-in user's workspace requests.
//
//  - A user who belongs to a company is routed to that company's database.
//    Membership is found in platform_user_directory, or for a first sign-in
//    from the Clerk invitation metadata (flowbuilderTenantId = company id).
//  - Anyone else is served from the platform database (workspaces created
//    before database-per-company, and self-service starter workspaces when
//    ALLOW_SELF_SERVICE_WORKSPACES is on).

export type WorkspaceRoute =
  | { kind: "platform" }
  | { kind: "company"; company: Company; db: Database }
  | { kind: "blocked"; status: number; error: string; code: string };

type UserLookup = { companyId: string | null; fromDirectory: boolean };

const USER_CACHE_MS = 60_000;
const userCompanyCache = new Map<string, { lookup: UserLookup; at: number }>();

export type ClerkUserLoader = (clerkUserId: string) => Promise<{ publicMetadata: Record<string, unknown> }>;

const defaultClerkUserLoader: ClerkUserLoader = (clerkUserId) => clerkClient.users.getUser(clerkUserId);

async function lookupUserCompany(clerkUserId: string, loadClerkUser: ClerkUserLoader): Promise<UserLookup> {
  const cached = userCompanyCache.get(clerkUserId);
  if (cached && Date.now() - cached.at < USER_CACHE_MS) return cached.lookup;

  let lookup: UserLookup;
  const [entry] = await controlDb
    .select({ companyId: userDirectoryTable.companyId })
    .from(userDirectoryTable)
    .where(eq(userDirectoryTable.clerkUserId, clerkUserId))
    .limit(1);
  if (entry) {
    lookup = { companyId: entry.companyId, fromDirectory: true };
  } else {
    const user = await loadClerkUser(clerkUserId);
    const invitedTo = user.publicMetadata.flowbuilderTenantId;
    const company = typeof invitedTo === "string" ? await getCompany(invitedTo) : null;
    lookup = { companyId: company?.id ?? null, fromDirectory: false };
  }
  userCompanyCache.set(clerkUserId, { lookup, at: Date.now() });
  return lookup;
}

export async function workspaceRouteFor(
  clerkUserId: string,
  loadClerkUser: ClerkUserLoader = defaultClerkUserLoader,
): Promise<WorkspaceRoute> {
  const { companyId } = await lookupUserCompany(clerkUserId, loadClerkUser);
  if (!companyId) return { kind: "platform" };
  const company = await getCompany(companyId);
  if (!company) return { kind: "platform" };
  if (company.status === "suspended") {
    return {
      kind: "blocked",
      status: 403,
      code: "company_suspended",
      error: `${company.name}'s workspace is suspended. Contact your FlowBuilder provider.`,
    };
  }
  if (company.status !== "active") {
    return {
      kind: "blocked",
      status: 503,
      code: "company_not_ready",
      error: `${company.name}'s workspace is still being set up. Try again in a minute.`,
    };
  }
  try {
    return { kind: "company", company, db: await companyDatabase(company) };
  } catch (error) {
    console.error(`Company database for ${company.slug} is unavailable`, error);
    return {
      kind: "blocked",
      status: 503,
      code: "company_database_unavailable",
      error: "Your company workspace is temporarily unavailable. Try again in a minute.",
    };
  }
}

// Records that this Clerk user belongs to the company, so later requests skip
// the Clerk lookup. Called once the user is an active member there.
export async function rememberUserCompany(input: {
  clerkUserId: string;
  companyId: string;
  email: string;
}): Promise<void> {
  const cached = userCompanyCache.get(input.clerkUserId);
  if (cached?.lookup.fromDirectory && cached.lookup.companyId === input.companyId) return;
  await controlDb
    .insert(userDirectoryTable)
    .values({ ...input, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: userDirectoryTable.clerkUserId,
      set: { companyId: input.companyId, email: input.email, updatedAt: sql`now()` },
    });
  userCompanyCache.set(input.clerkUserId, {
    lookup: { companyId: input.companyId, fromDirectory: true },
    at: Date.now(),
  });
}

export function forgetUserRouting(clerkUserId?: string): void {
  if (clerkUserId) userCompanyCache.delete(clerkUserId);
  else userCompanyCache.clear();
}
