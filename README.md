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
2. Copy the settings file, then add your Clerk development keys (from the Clerk dashboard):
   ```bash
   cp .env.example .env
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
| Create a migration after changing `lib/db/src/schema` | `pnpm db:generate` |
| Apply migrations | `pnpm db:migrate` |

## Changing the database schema

1. Edit the tables in `lib/db/src/schema`.
2. Run `pnpm db:generate`. Review the new SQL file in `lib/db/drizzle/` and commit it.
3. Run `pnpm db:migrate` locally.

CI fails if the schema changed without a generated migration. Deploys apply
migrations before the new API version starts, so a change must also work with
the code that's currently running: add columns as nullable or with a default,
and remove a column only after the code has stopped using it.

## Where things live

- `artifacts/flowbuilder`: web app
- `artifacts/api-server`: API routes, Clerk middleware, server startup
- `lib/api-spec/openapi.yaml`: API contract (source of truth)
- `lib/db/src/schema`: database tables; `lib/db/drizzle`: migrations
- `deploy/aws`: Dockerfile, CloudFormation templates and deployment guide
- `.github/workflows`: CI and deploys

## Architecture notes

- Each workspace is tenant-scoped. A signed-in Clerk user is linked to a
  workspace member by Clerk user ID (`flow_users.clerk_user_id`).
- Submitted requests keep snapshots of the workflow's form and approval stages,
  so later workflow edits don't change existing requests.
- The API runs a due-date reminder sweep every 15 minutes. It is safe to run
  several API instances: duplicate reminders are skipped.
