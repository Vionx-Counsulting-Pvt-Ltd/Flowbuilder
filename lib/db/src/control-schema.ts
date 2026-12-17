import { index, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

// Control-plane tables. These live only in the platform (control) database,
// never in a company database. Migrations: drizzle.control.config.ts.

export type CompanyStatus = "provisioning" | "active" | "suspended" | "failed";

// One row per company (SaaS customer). Each company has its own PostgreSQL
// database and login role; the company id is also the id of the single
// flow_tenants row inside that database.
export const companiesTable = pgTable("platform_companies", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  status: text("status").$type<CompanyStatus>().notNull().default("provisioning"),
  adminName: text("admin_name").notNull(),
  adminEmail: text("admin_email").notNull(),
  // Settings used to seed the company database. After provisioning, the
  // flow_tenants row in the company database is the source of truth.
  initialSettings: jsonb("initial_settings").$type<CompanySeedSettings>().notNull(),
  databaseName: text("database_name").notNull().unique(),
  databaseRole: text("database_role").notNull().unique(),
  // AES-256-GCM encrypted with TENANT_DB_SECRET_KEY. Null until provisioned.
  databasePasswordEncrypted: text("database_password_encrypted"),
  provisioningError: text("provisioning_error"),
  provisionedAt: timestamp("provisioned_at", { withTimezone: true }),
  adminInvitationId: text("admin_invitation_id"),
  createdByClerkUserId: text("created_by_clerk_user_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export type CompanySeedSettings = {
  plan: "starter" | "professional" | "enterprise";
  memberLimit: number;
  requestLimit: number;
  logoUrl: string | null;
  primaryColor: string | null;
  customDomain: string | null;
};

// Which company a signed-in Clerk user belongs to, so a request can be routed
// to the right database without calling Clerk each time.
export const userDirectoryTable = pgTable(
  "platform_user_directory",
  {
    clerkUserId: text("clerk_user_id").primaryKey(),
    companyId: text("company_id")
      .notNull()
      .references(() => companiesTable.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("platform_user_directory_company_idx").on(table.companyId)],
);

export const platformAuditEventsTable = pgTable(
  "platform_audit_events",
  {
    id: text("id").primaryKey(),
    companyId: text("company_id").references(() => companiesTable.id, { onDelete: "set null" }),
    actorClerkUserId: text("actor_clerk_user_id"),
    actorEmail: text("actor_email"),
    action: text("action").notNull(),
    detail: text("detail"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("platform_audit_events_created_idx").on(table.createdAt)],
);
