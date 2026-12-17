# Deploying FlowBuilder to AWS with Neon

This folder holds everything needed to run FlowBuilder on AWS with a Neon
Postgres database. Replit does not use any file here, and the Replit workspace
and deployment keep working as before (see "What stays the same on Replit").

```
Users ──► CloudFront (app.example.com)
            ├── /*      ──► S3 (web build, private, Origin Access Control)
            └── /api/*  ──► ALB ──► ECS Fargate (API image from api.Dockerfile)
                                       ├──► Neon Postgres (pooled connection, TLS)
                                       ├──► S3 (tenant uploads, presigned URLs)
                                       └──► Clerk
```

## Files

| File | Purpose |
|---|---|
| `api.Dockerfile` (+ `.dockerignore`) | API image for ECS. Build from the repo root. |
| `api.env.example` | API settings for the ECS task definition. |
| `web.env.example` | Settings for the web build. |
| `cloudfront-forwarded-host.js` | CloudFront Function for the `/api/*` behavior. |
| `s3-uploads-cors.json` | CORS for the uploads bucket (browser PUT uploads). |
| `iam-task-policy.json` | ECS task role permissions for the uploads bucket. |

## What changed in the app

All of these are inactive unless their settings are present, so Replit is unaffected.

- **File storage** (`artifacts/api-server/src/lib/objectStorage.ts`, `s3ObjectStorage.ts`):
  `STORAGE_PROVIDER=s3` stores uploads in S3. The default, `replit`, keeps the
  existing Replit storage. Both use the same `PRIVATE_OBJECT_DIR` and
  `PUBLIC_OBJECT_SEARCH_PATHS` settings in `/<bucket>/<prefix>` form, and the same
  key layout (`<prefix>/tenants/<tenantId>/uploads/<fileId>`).
- **Database pool** (`lib/db/src/index.ts`): optional `PG_POOL_MAX`,
  `PG_IDLE_TIMEOUT_MS` and `PG_CONNECTION_TIMEOUT_MS`. An idle-connection error
  handler stops the process from crashing when Neon closes an idle connection.
- **Migrations** (`lib/db/drizzle/`): versioned migrations, starting with
  `0000_baseline` (the current schema). New scripts: `generate`, `migrate`,
  `migrate:mark-baseline`, and `clerk:remap-user-ids` for the Clerk cutover.
- **Web build** (`artifacts/flowbuilder/vite.config.ts`): `vite build` no longer
  needs `PORT`. The dev server still requires it.

## 1. Neon

1. Create a Neon project in the same AWS region as ECS (for example
   `aws-ap-southeast-1`). Create a database such as `flowbuilder`.
2. Branches: `main` for production, `staging` for staging. Use short-lived
   branches for pull requests if you like.
3. Connection strings:
   - **App (ECS):** the pooled string (host contains `-pooler`), with `sslmode=require`.
   - **Migrations and `pg_dump`/`pg_restore`:** the direct string (no `-pooler`).
4. Production compute: autoscaling with a minimum of about 0.5 CU, and turn
   scale-to-zero off to avoid cold-start delays. Staging can scale to zero.
   The API's 15-minute due-date reminder sweep wakes the database anyway.
5. Set the point-in-time restore window (7 days or more on a paid plan).
6. Optional: restrict access with Neon IP Allow (your NAT gateway's IP) or
   Neon Private Networking (AWS PrivateLink).

The app's `pg_advisory_xact_lock` calls only last for one transaction, so they
work through Neon's pooler.

## 2. Database schema

**New, empty database** (staging, tests):
```bash
DATABASE_URL="$NEON_DIRECT_URL" pnpm --filter @workspace/db run migrate
```

**Production cutover from Replit** (keeps your data):
```bash
pg_dump --no-owner --no-acl -Fc "$REPLIT_DATABASE_URL" -f flowbuilder.dump
```
```bash
pg_restore --no-owner --no-acl -d "$NEON_DIRECT_URL" flowbuilder.dump
```
```bash
DATABASE_URL="$NEON_DIRECT_URL" pnpm --filter @workspace/db run migrate:mark-baseline
```
The last step records `0000_baseline` as applied without running it, because
the tables already exist. It refuses to run on an empty database.

**Schema changes from now on.** Replit keeps using `db push`. When the schema in
`lib/db/src/schema` changes, also run this and commit the new file in
`lib/db/drizzle/`, so AWS gets the change:
```bash
DATABASE_URL=postgres://unused pnpm --filter @workspace/db run generate
```
Review the generated SQL, then run `migrate` against Neon as part of each deploy.

## 3. S3

- **Web bucket:** private, served by CloudFront through Origin Access Control.
- **Uploads bucket** (for example `flowbuilder-uploads-prod`): private, Block
  Public Access on, default encryption on. Apply `s3-uploads-cors.json` with your
  real domain:
  ```bash
  aws s3api put-bucket-cors --bucket flowbuilder-uploads-prod --cors-configuration file://deploy/aws/s3-uploads-cors.json
  ```
- Move existing Replit uploads into the same keys under `PRIVATE_OBJECT_DIR`, so
  file links saved in requests keep working.

## 4. API on ECS Fargate

1. Build and push the image:
   ```bash
   docker build -f deploy/aws/api.Dockerfile -t flowbuilder-api .
   ```
   Then tag it and push it to ECR.
2. Task definition: 0.5 vCPU, 1 GB, container port 8080. Settings from
   `api.env.example`: put `DATABASE_URL` and `CLERK_SECRET_KEY` in Secrets Manager.
3. Task role: `iam-task-policy.json` with your bucket name. `s3:ListBucket`
   makes a missing file return 404 instead of 403.
4. Service: 2 tasks across two availability zones, behind an ALB. Target group
   health check: `GET /api/healthz`. Running several tasks is safe: the reminder
   sweep skips notifications that already exist.
5. ALB: HTTPS only. Allow traffic only from CloudFront (the managed CloudFront
   prefix list, plus a secret header that CloudFront adds).

## 5. Web on S3 + CloudFront

1. Build with the settings in `web.env.example`:
   ```bash
   pnpm install --frozen-lockfile
   ```
   ```bash
   BASE_PATH=/ NODE_ENV=production VITE_CLERK_PUBLISHABLE_KEY=pk_live_xxx VITE_CLERK_PROXY_URL=https://app.example.com/api/__clerk pnpm --filter @workspace/flowbuilder run build
   ```
2. Upload `artifacts/flowbuilder/dist/public` to the web bucket. Cache `assets/*`
   for a long time and `index.html` with `no-cache`.
3. CloudFront distribution:
   - Default behavior → web bucket. Return `/index.html` with status 200 for 403
     and 404, so page routes such as `/requests/42` load the app.
   - `/api/*` behavior → ALB origin (HTTPS). Caching disabled. Origin request
     policy `AllViewerExceptHostHeader`. Allow all HTTP methods. Attach
     `cloudfront-forwarded-host.js` as a viewer-request function. The API needs
     the viewer's hostname for Clerk's proxy and invitation links.
   - Certificate from ACM in `us-east-1`, plus a Route 53 alias for your domain.

## 6. Clerk

On Replit, Clerk is managed by Replit. For AWS:

1. Create your own Clerk application and a production instance for your domain.
2. Set `CLERK_SECRET_KEY` and `CLERK_PUBLISHABLE_KEY` on the API, and
   `VITE_CLERK_PUBLISHABLE_KEY` for the web build.
3. Either keep the proxy (`VITE_CLERK_PROXY_URL=https://<domain>/api/__clerk`,
   and set the proxy URL in Clerk), or use Clerk's standard DNS records and leave
   `VITE_CLERK_PROXY_URL` unset.
4. Existing users: export them from the Replit-managed instance and import them
   into the new one, including `public_metadata` (it holds
   `flowbuilderPlatformAdmin` and `flowbuilderTenantId`). Users with passwords
   may need to reset them.
5. **Relink members to their new Clerk IDs.** FlowBuilder finds members by
   Clerk user ID (`flow_users.clerk_user_id`), and imported users get new IDs.
   Without this step, every existing user would sign in to a new, empty
   workspace. The script matches by email and changes nothing without `--apply`:
   ```bash
   DATABASE_URL="$NEON_DIRECT_URL" CLERK_SECRET_KEY=sk_live_xxx pnpm --filter @workspace/db run clerk:remap-user-ids
   ```
   ```bash
   DATABASE_URL="$NEON_DIRECT_URL" CLERK_SECRET_KEY=sk_live_xxx pnpm --filter @workspace/db run clerk:remap-user-ids -- --apply
   ```
   Check the members it lists as not found or ambiguous before going live.
6. Pending invitations from Replit belong to the old Clerk instance. Resend them
   from FlowBuilder after the cutover.

## Cutover checklist

1. Staging fully tested: sign-up and invitations, uploads and downloads, approvals, reminders.
2. Freeze writes on Replit.
3. `pg_dump` → `pg_restore` → `migrate:mark-baseline`.
4. Copy uploads to S3.
5. Import Clerk users, then run `clerk:remap-user-ids` (dry run, then `--apply`).
6. Switch DNS to CloudFront.
7. Resend pending invitations.
8. Keep Replit available read-only for a week as a fallback.

## What stays the same on Replit

- No new settings are needed. `STORAGE_PROVIDER` defaults to `replit`, and the
  pool settings default to node-postgres's own defaults.
- `scripts/post-merge.sh` (`pnpm install --frozen-lockfile` and `db push`) still
  works: `pnpm-lock.yaml` includes the new AWS SDK packages, and `push` is unchanged.
- The `.replit` and `.replit-artifact` deployment settings are untouched.
