# FlowBuilder

A workflow and approvals platform for teams to build business processes, submit
requests, assign owners, and track decisions.

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- API: Express 5 (`artifacts/api-server`), bundled with esbuild
- Web: React, Vite, Wouter, TanStack Query (`artifacts/flowbuilder`)
- Database: PostgreSQL ([Neon](https://neon.tech) in AWS environments) with Drizzle ORM (`lib/db`)
- Auth: [Clerk](https://clerk.com)
- File uploads: Amazon S3 (presigned URLs)
- API contract: OpenAPI (`lib/api-spec/openapi.yaml`), with generated Zod schemas and React Query hooks
- Hosting: AWS (CloudFront, S3, ECS Fargate). See [deploy/aws/README.md](deploy/aws/README.md).

## Local development

You need Node.js 24, pnpm 10 (`corepack enable`), and Docker.

1. Install dependencies:
   ```bash
   pnpm install
   ```
2. Copy the settings file, then add your Clerk development keys (from the
   Clerk dashboard) and a key for company database passwords:
   ```bash
   cp .env.example .env
   ```
   ```bash
   echo "TENANT_DB_SECRET_KEY=$(openssl rand -base64 32)" >> .env
   ```
3. Start Postgres and the local S3-compatible store:
   ```bash
   pnpm dev:services
   ```
4. Create the database tables:
   ```bash
   pnpm db:migrate
   ```
5. Start the API (port 8080) and the web app (port 5173) in two terminals:
   ```bash
   pnpm dev:api
   ```
   ```bash
   pnpm dev:web
   ```
6. Open http://localhost:5173. The web dev server forwards `/api` to the API.
7. To create companies, make your Clerk user a platform administrator: in the
   Clerk dashboard, open the user and set its **public metadata** to
   `{"flowbuilderPlatformAdmin": true}`. Then open http://localhost:5173/platform.

To work against a Neon branch instead of the local database, put that branch's
connection string in `DATABASE_URL` in `.env`.

## Common tasks

| Task | Command |
|---|---|
| Typecheck everything | `pnpm run typecheck` |
| Typecheck and build | `pnpm run build` |
| Fast API tests | `pnpm test` |
| All API tests (needs the database) | `pnpm --filter @workspace/api-server run test:all` |
| Regenerate API client and schemas after editing `openapi.yaml` | `pnpm --filter @workspace/api-spec run codegen` |
| Create a migration after changing a schema | `pnpm db:generate` |
| Apply migrations | `pnpm db:migrate` |

## Companies and databases (SaaS)

FlowBuilder is multi-company: each company has **its own PostgreSQL database**
and login role, on the same server as the platform database by default.

- **Platform database** (`DATABASE_URL`): the company registry
  (`platform_companies`), which user belongs to which company
  (`platform_user_directory`) and platform activity. Its schema is
  `lib/db/src/control-schema.ts`, migrations in `lib/db/drizzle-control`.
- **Company databases** (`fb_<short-name>`): all of one company's workspace
  data (the `flow_*` tables from `lib/db/src/schema`, migrations in
  `lib/db/drizzle`). Each is reachable only by its own role
  (`fb_<short-name>_app`), whose password is stored encrypted with
  `TENANT_DB_SECRET_KEY`.
- **Platform console** (`/platform` in the web app): platform administrators
  (Clerk public metadata `flowbuilderPlatformAdmin: true`) create companies,
  change plans, limits and branding, suspend or reactivate them, and resend
  the first admin's invitation. Creating a company creates its role and
  database, applies the schema, seeds the default roles and the invited
  admin, then sends the Clerk invitation. If a step fails, the console offers
  **Retry setup**; every step can safely run again.
- **Routing:** each API request runs against the signed-in user's company
  database (`runWithDatabase` in `lib/db`; route code just uses `db`). A user
  is matched to a company by the directory, or on first sign-in by the
  invitation's `flowbuilderTenantId`.
- **Migrations:** the API applies pending workspace migrations to a company
  database the first time it opens it, so a deploy upgrades every company as
  its users return. The deploy workflow migrates the platform database.
- Users who sign up without an invitation get no workspace unless
  `ALLOW_SELF_SERVICE_WORKSPACES=true`, which gives them a starter workspace in
  the platform database. That database also keeps any workspaces created
  before database-per-company.

## Changing the database schema

1. Edit the tables in `lib/db/src/schema` (company data) or
   `lib/db/src/control-schema.ts` (platform registry).
2. Run `pnpm db:generate`. Review the new SQL files in `lib/db/drizzle/` or
   `lib/db/drizzle-control/` and commit them.
3. Run `pnpm db:migrate` locally.

CI fails if a schema changed without a generated migration. Deploys apply
migrations before the new API version starts (company databases: when first
opened by the new version), so a change must also work with the code that's
currently running: add columns as nullable or with a default, and remove a
column only after the code has stopped using it.

## Where things live

- `artifacts/flowbuilder`: web app
- `artifacts/api-server`: API routes, Clerk middleware, server startup
- `lib/api-spec/openapi.yaml`: API contract (source of truth)
- `lib/db/src/schema`: company database tables; `lib/db/drizzle`: their migrations
- `lib/db/src/control-schema.ts`, `lib/db/drizzle-control`: platform database
- `artifacts/api-server/src/lib/tenancy`: company database provisioning, routing and migrations
- `artifacts/api-server/src/routes/platform.ts`, `artifacts/flowbuilder/src/PlatformConsole.tsx`: platform console
- `deploy/aws`: Dockerfile, CloudFormation templates and deployment guide
- `.github/workflows`: CI and deploys

## Architecture notes

- Each company's workspace lives in its own database (see above). Inside it, a
  signed-in Clerk user is linked to a member by Clerk user ID
  (`flow_users.clerk_user_id`). A user belongs to one company.
- Submitted requests keep snapshots of the workflow's form and approval stages,
  so later workflow edits don't change existing requests.
- The API runs a due-date reminder sweep every 15 minutes over the platform
  database and every active company database. It is safe to run several API
  instances: duplicate reminders are skipped.
