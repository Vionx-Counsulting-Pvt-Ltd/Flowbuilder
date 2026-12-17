import { clerkClient } from "@clerk/express";

// A platform administrator is a Clerk user whose public metadata has
// flowbuilderPlatformAdmin: true (set in the Clerk dashboard). Platform
// administrators manage companies; they need no company membership.

export type PlatformAdminProfile = {
  clerkUserId: string;
  isPlatformAdmin: boolean;
  name: string;
  email: string;
};

const CACHE_MS = 30_000;
const cache = new Map<string, { profile: PlatformAdminProfile; at: number }>();

export async function platformAdminProfile(clerkUserId: string): Promise<PlatformAdminProfile> {
  const cached = cache.get(clerkUserId);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.profile;
  const user = await clerkClient.users.getUser(clerkUserId);
  const email = user.primaryEmailAddress?.emailAddress ?? "";
  const profile: PlatformAdminProfile = {
    clerkUserId,
    isPlatformAdmin: user.publicMetadata.flowbuilderPlatformAdmin === true,
    name: [user.firstName, user.lastName].filter(Boolean).join(" ") || email || "Platform administrator",
    email,
  };
  cache.set(clerkUserId, { profile, at: Date.now() });
  return profile;
}

export async function isPlatformAdmin(clerkUserId: string): Promise<boolean> {
  return (await platformAdminProfile(clerkUserId)).isPlatformAdmin;
}
