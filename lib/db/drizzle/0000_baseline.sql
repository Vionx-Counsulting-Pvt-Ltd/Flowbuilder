CREATE TABLE "flow_audit_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"request_id" integer,
	"entity_type" text DEFAULT 'request' NOT NULL,
	"entity_id" text NOT NULL,
	"actor_user_id" text,
	"action" text NOT NULL,
	"comment" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "flow_notifications" (
	"id" serial PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"user_id" text NOT NULL,
	"request_id" integer,
	"title" text NOT NULL,
	"message" text DEFAULT '' NOT NULL,
	"type" text DEFAULT 'status_change' NOT NULL,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "flow_requests" (
	"id" serial PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"request_code" text NOT NULL,
	"workflow_id" text NOT NULL,
	"requester_id" text NOT NULL,
	"status" text DEFAULT 'submitted' NOT NULL,
	"current_stage" integer DEFAULT 0 NOT NULL,
	"assigned_user_id" text,
	"assigned_role_id" text,
	"due_at" timestamp with time zone,
	"form_data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"fields_snapshot" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"stages_snapshot" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"routing_snapshot" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"approved_stage_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "flow_requests_request_code_unique" UNIQUE("request_code")
);
--> statement-breakpoint
CREATE TABLE "flow_roles" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"permissions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "flow_tenants" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"plan" text DEFAULT 'starter' NOT NULL,
	"member_limit" integer DEFAULT 20 NOT NULL,
	"request_limit" integer DEFAULT 10000 NOT NULL,
	"logo_url" text,
	"primary_color" text,
	"custom_domain" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "flow_users" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"clerk_user_id" text,
	"clerk_invitation_id" text,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"role_id" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"manager_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "flow_users_clerk_user_id_unique" UNIQUE("clerk_user_id")
);
--> statement-breakpoint
CREATE TABLE "flow_workflows" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"name" text NOT NULL,
	"category" text DEFAULT 'Operations' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"routing" text DEFAULT 'sequential' NOT NULL,
	"fields" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"stages" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"owner_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "flow_reference_rows" (
	"id" text PRIMARY KEY NOT NULL,
	"table_id" text NOT NULL,
	"values" jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "flow_reference_tables" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"columns" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "flow_staff_managers" (
	"workflow_id" text NOT NULL,
	"user_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "flow_staff" (
	"id" text PRIMARY KEY NOT NULL,
	"tenant_id" text NOT NULL,
	"workflow_id" text NOT NULL,
	"request_id" integer NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"fields" jsonb NOT NULL,
	"values" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "flow_audit_events" ADD CONSTRAINT "flow_audit_events_tenant_id_flow_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."flow_tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_audit_events" ADD CONSTRAINT "flow_audit_events_request_id_flow_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."flow_requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_audit_events" ADD CONSTRAINT "flow_audit_events_actor_user_id_flow_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."flow_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_notifications" ADD CONSTRAINT "flow_notifications_tenant_id_flow_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."flow_tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_notifications" ADD CONSTRAINT "flow_notifications_user_id_flow_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."flow_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_notifications" ADD CONSTRAINT "flow_notifications_request_id_flow_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."flow_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_requests" ADD CONSTRAINT "flow_requests_tenant_id_flow_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."flow_tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_requests" ADD CONSTRAINT "flow_requests_workflow_id_flow_workflows_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."flow_workflows"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_requests" ADD CONSTRAINT "flow_requests_requester_id_flow_users_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."flow_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_roles" ADD CONSTRAINT "flow_roles_tenant_id_flow_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."flow_tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_users" ADD CONSTRAINT "flow_users_tenant_id_flow_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."flow_tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_users" ADD CONSTRAINT "flow_users_role_id_flow_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."flow_roles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_workflows" ADD CONSTRAINT "flow_workflows_tenant_id_flow_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."flow_tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_workflows" ADD CONSTRAINT "flow_workflows_owner_user_id_flow_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."flow_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_reference_rows" ADD CONSTRAINT "flow_reference_rows_table_id_flow_reference_tables_id_fk" FOREIGN KEY ("table_id") REFERENCES "public"."flow_reference_tables"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_reference_tables" ADD CONSTRAINT "flow_reference_tables_tenant_id_flow_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."flow_tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_staff_managers" ADD CONSTRAINT "flow_staff_managers_workflow_id_flow_workflows_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."flow_workflows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_staff_managers" ADD CONSTRAINT "flow_staff_managers_user_id_flow_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."flow_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_staff" ADD CONSTRAINT "flow_staff_tenant_id_flow_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."flow_tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_staff" ADD CONSTRAINT "flow_staff_workflow_id_flow_workflows_id_fk" FOREIGN KEY ("workflow_id") REFERENCES "public"."flow_workflows"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "flow_staff" ADD CONSTRAINT "flow_staff_request_id_flow_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."flow_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "flow_notifications_due_reminder_unique_idx" ON "flow_notifications" USING btree ("user_id","request_id","type") WHERE "flow_notifications"."type" IN ('due_soon', 'overdue');--> statement-breakpoint
CREATE UNIQUE INDEX "flow_roles_tenant_name_idx" ON "flow_roles" USING btree ("tenant_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "flow_users_tenant_email_idx" ON "flow_users" USING btree ("tenant_id","email");--> statement-breakpoint
CREATE UNIQUE INDEX "flow_workflows_tenant_name_idx" ON "flow_workflows" USING btree ("tenant_id","name") WHERE "flow_workflows"."status" <> 'deleted';--> statement-breakpoint
CREATE UNIQUE INDEX "flow_staff_manager_idx" ON "flow_staff_managers" USING btree ("workflow_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "flow_staff_request_idx" ON "flow_staff" USING btree ("request_id");