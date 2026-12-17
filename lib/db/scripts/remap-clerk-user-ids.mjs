// Relinks FlowBuilder members to their user IDs in a NEW Clerk instance.
//
// Members are found by Clerk user ID (flow_users.clerk_user_id). Users imported
// into another Clerk instance (for example when moving from Replit's managed
// Clerk to your own) get new IDs. Without relinking, each existing user would
// sign in to a new, empty workspace.
//
// This script reads every user from the new Clerk instance, matches them to
// linked members by primary email (case-insensitive), and updates
// clerk_user_id. It changes nothing unless --apply is given.
//
// Usage (run after importing users into the new Clerk instance):
//   DATABASE_URL=<neon direct url> CLERK_SECRET_KEY=<new instance sk_live_...> \
//     pnpm --filter @workspace/db run clerk:remap-user-ids            # dry run
//   ... pnpm --filter @workspace/db run clerk:remap-user-ids -- --apply
import pg from "pg";

const apply = process.argv.includes("--apply");
const apiUrl = (process.env.CLERK_API_URL ?? "https://api.clerk.com").replace(/\/+$/, "");

for (const name of ["DATABASE_URL", "CLERK_SECRET_KEY"]) {
  if (!process.env[name]) {
    console.error(`${name} must be set.`);
    process.exit(1);
  }
}

async function listClerkUsers() {
  const users = [];
  const limit = 500;
  for (let offset = 0; ; offset += limit) {
    const response = await fetch(`${apiUrl}/v1/users?limit=${limit}&offset=${offset}&order_by=created_at`, {
      headers: { Authorization: `Bearer ${process.env.CLERK_SECRET_KEY}` },
    });
    if (!response.ok) {
      throw new Error(`Clerk returned ${response.status} when listing users: ${await response.text()}`);
    }
    const page = await response.json();
    users.push(...page);
    if (page.length < limit) return users;
  }
}

function primaryEmail(user) {
  const primary = user.email_addresses?.find((address) => address.id === user.primary_email_address_id);
  return primary?.email_address?.trim().toLowerCase() || undefined;
}

const clerkUsers = await listClerkUsers();
const idsByEmail = new Map();
for (const user of clerkUsers) {
  const email = primaryEmail(user);
  if (!email) continue;
  idsByEmail.set(email, [...(idsByEmail.get(email) ?? []), user.id]);
}

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const summary = { relinked: 0, alreadyLinked: 0, notInClerk: [], ambiguous: [] };
try {
  await client.query("begin");
  const { rows: members } = await client.query(
    "select id, tenant_id, email, clerk_user_id from flow_users where clerk_user_id is not null order by email",
  );
  const emailCounts = new Map();
  for (const member of members) {
    const email = member.email.trim().toLowerCase();
    emailCounts.set(email, (emailCounts.get(email) ?? 0) + 1);
  }

  // Free every ID that will move first, so the unique constraint on
  // clerk_user_id cannot clash while IDs are swapped.
  const updates = [];
  for (const member of members) {
    const email = member.email.trim().toLowerCase();
    const ids = idsByEmail.get(email) ?? [];
    if (ids.length === 0) summary.notInClerk.push(email);
    else if (ids.length > 1 || emailCounts.get(email) > 1) summary.ambiguous.push(email);
    else if (ids[0] === member.clerk_user_id) summary.alreadyLinked += 1;
    else updates.push({ id: member.id, newClerkUserId: ids[0] });
  }
  for (const update of updates) {
    await client.query("update flow_users set clerk_user_id = null where id = $1", [update.id]);
  }
  for (const update of updates) {
    await client.query(
      "update flow_users set clerk_user_id = $1, updated_at = now() where id = $2",
      [update.newClerkUserId, update.id],
    );
  }
  summary.relinked = updates.length;
  await client.query(apply ? "commit" : "rollback");
} catch (error) {
  await client.query("rollback").catch(() => {});
  throw error;
} finally {
  await client.end();
}

console.log(`${apply ? "Applied" : "Dry run (nothing changed; add --apply to write)"}:`);
console.log(`  members relinked to a new Clerk ID: ${summary.relinked}`);
console.log(`  members already linked correctly:  ${summary.alreadyLinked}`);
console.log(`  members with no Clerk user by that email (left unchanged): ${summary.notInClerk.length}`);
for (const email of summary.notInClerk) console.log(`    - ${email}`);
console.log(`  emails matching more than one user or member (left unchanged): ${summary.ambiguous.length}`);
for (const email of summary.ambiguous) console.log(`    - ${email}`);
