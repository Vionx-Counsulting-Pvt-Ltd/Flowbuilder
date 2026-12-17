CREATE TABLE "platform_companies" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"status" text DEFAULT 'provisioning' NOT NULL,
	"admin_name" text NOT NULL,
	"admin_email" text NOT NULL,
	"initial_settings" jsonb NOT NULL,
	"database_name" text NOT NULL,
	"database_role" text NOT NULL,
	"database_password_encrypted" text,
	"provisioning_error" text,
	"provisioned_at" timestamp with time zone,
	"admin_invitation_id" text,
	"created_by_clerk_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_companies_slug_unique" UNIQUE("slug"),
	CONSTRAINT "platform_companies_database_name_unique" UNIQUE("database_name"),
	CONSTRAINT "platform_companies_database_role_unique" UNIQUE("database_role")
);
--> statement-breakpoint
CREATE TABLE "platform_audit_events" (
	"id" text PRIMARY KEY NOT NULL,
	"company_id" text,
	"actor_clerk_user_id" text,
	"actor_email" text,
	"action" text NOT NULL,
	"detail" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform_user_directory" (
	"clerk_user_id" text PRIMARY KEY NOT NULL,
	"company_id" text NOT NULL,
	"email" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "platform_audit_events" ADD CONSTRAINT "platform_audit_events_company_id_platform_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."platform_companies"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_user_directory" ADD CONSTRAINT "platform_user_directory_company_id_platform_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."platform_companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "platform_audit_events_created_idx" ON "platform_audit_events" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "platform_user_directory_company_idx" ON "platform_user_directory" USING btree ("company_id");