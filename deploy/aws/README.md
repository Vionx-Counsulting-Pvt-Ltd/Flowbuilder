# Deploying FlowBuilder to AWS with Neon

```
Users ──► CloudFront (one address for the app and the API)
            ├── /*      ──► S3 web bucket (private, Origin Access Control)
            └── /api/*  ──► Application Load Balancer ──► ECS Fargate (API)
                             (CloudFront only:              ├──► Neon Postgres (TLS)
                              prefix list + secret header)  ├──► S3 uploads bucket (presigned URLs)
                                                            └──► Clerk
```

Region: **ap-southeast-1** (Singapore), matching the Neon project.

| Environment | AWS stack | Neon branch | Deployed by |
|---|---|---|---|
| staging | `flowbuilder-staging` | `staging` | every push to `main` |
| production | `flowbuilder-production` | `production` | running the Deploy workflow by hand |

## Files

| File | What it is |
|---|---|
| `cloudformation/bootstrap.yaml` | One-time setup: GitHub deploy role, CloudFormation role, ECR repository. |
| `cloudformation/app.yaml` | One environment: VPC, load balancer, ECS service, S3 buckets, CloudFront, alarms. |
| `api.Dockerfile` | API image. |
| `../../.github/workflows/deploy.yml` | Builds, migrates and deploys. |
| `../../.github/workflows/ci.yml` | Tests, migration check, template lint, image build. |

## Already set up

- **Neon project** `FlowBuilder` (`gentle-field-19229747`) in `aws-ap-southeast-1`, Postgres 17, database `flowbuilder`:
  - `production` branch: empty, waiting for the data from Replit (see "Moving production data").
  - `staging` branch: schema applied (migration `0000_baseline`).

## One-time setup

### 1. Bootstrap stack (an AWS administrator runs this once)

The `Claude` IAM user only has read access, so an administrator creates this stack:

```bash
aws cloudformation deploy --region ap-southeast-1 --stack-name flowbuilder-bootstrap --template-file deploy/aws/cloudformation/bootstrap.yaml --capabilities CAPABILITY_NAMED_IAM
```

It creates:
- `flowbuilder-github-deploy`: assumed by GitHub Actions through the account's
  existing GitHub OIDC provider, only from this repository's `staging` and
  `production` environments.
- `flowbuilder-cfn-exec`: CloudFormation uses it to create the app's resources.
- ECR repository `flowbuilder-api`, with immutable tags and scan on push.

Show the role ARNs for step 3:
```bash
aws cloudformation describe-stacks --region ap-southeast-1 --stack-name flowbuilder-bootstrap --query "Stacks[0].Outputs" --output table
```

### 2. App secrets (one per environment)

In the Neon console, open project FlowBuilder, choose the branch, then **Connect**:
- the **pooled** string (host contains `-pooler`) goes into the AWS secret below as `DATABASE_URL`;
- the **direct** string goes into the AWS secret as `TENANT_DATABASE_ADMIN_URL`
  (the API uses it to create each company's database and role), and into
  GitHub as `NEON_DIRECT_URL` (step 3), for migrations.

Generate a key that encrypts the company database passwords. Keep a copy
somewhere safe: if it is lost or changed, the API can no longer open existing
company databases.
```bash
openssl rand -base64 32
```

Create the secret with these four values:
```bash
aws secretsmanager create-secret --region ap-southeast-1 --name flowbuilder/staging/app --secret-string '{"DATABASE_URL":"postgresql://...-pooler.../flowbuilder?sslmode=require","TENANT_DATABASE_ADMIN_URL":"postgresql://.../flowbuilder?sslmode=require","CLERK_SECRET_KEY":"sk_test_...","TENANT_DB_SECRET_KEY":"<generated key>"}'
```
Repeat with `flowbuilder/production/app` (production branch, Clerk production
key, its own generated key). Note each secret's ARN.

Each company created in the platform console becomes a database
`fb_<short-name>` with its own role on the same Neon branch. Neon limits the
number of databases per branch (500 at the time of writing; check the limits
for your Neon plan).

### 3. GitHub environments

In the repository, open Settings, then Environments. Create `staging` and `production`.
For `production`, add required reviewers so deploys need approval.

Set these on **each** environment:

| Name | Kind | Value |
|---|---|---|
| `AWS_DEPLOY_ROLE_ARN` | variable | `GitHubDeployRoleArn` from step 1 |
| `AWS_CFN_EXEC_ROLE_ARN` | variable | `CloudFormationExecutionRoleArn` from step 1 |
| `APP_SECRET_ARN` | variable | that environment's secret ARN from step 2 |
| `CLERK_PUBLISHABLE_KEY` | variable | Clerk publishable key (`pk_...`) |
| `NEON_DIRECT_URL` | **secret** | Neon direct connection string for that environment's branch |

Optional variables:

| Name | Default | Purpose |
|---|---|---|
| `DESIRED_COUNT` | 2 | Minimum API tasks. 1 is enough for staging. |
| `MAX_COUNT` | 4 | Maximum API tasks when scaling on CPU. |
| `VPC_CIDR` | 10.40.0.0/16 | Use 10.41.0.0/16 for production, to keep networks distinct. |
| `ALARM_EMAIL` | none | Email for alarms. Confirm the subscription email AWS sends. |
| `DOMAIN_NAME`, `CERTIFICATE_ARN`, `HOSTED_ZONE_ID` | none | Custom domain (see below). |
| `ORIGIN_DOMAIN_NAME`, `ORIGIN_CERTIFICATE_ARN` | none | HTTPS between CloudFront and the load balancer (see below). |
| `CLERK_PROXY_URL` | none | `https://<domain>/api/__clerk` if Clerk is proxied through the API. |
| `AWS_REGION` | ap-southeast-1 | |

Until the required values are set, the Deploy workflow skips with a warning.

### 4. Clerk

- **Staging:** a Clerk development instance works with the CloudFront address.
- **Production:** Clerk production instances need your own domain. Either add
  the DNS records Clerk lists, or proxy Clerk through the API by setting
  `CLERK_PROXY_URL=https://<domain>/api/__clerk` and the same proxy URL in Clerk.

Make the first platform administrator: in the Clerk dashboard, open your user
and set its **public metadata** to `{"flowbuilderPlatformAdmin": true}`. Then
open `https://<app address>/platform` to create companies.

### 5. Deploy

- **Staging:** push to `main`, or run Actions > Deploy with `staging`.
- **Production:** run Actions > Deploy with `production`, after the data move below.

Each deploy:
1. builds and pushes the API image, tagged with the commit;
2. applies the platform database migrations to that environment's Neon branch
   (each company database is migrated by the API when it first opens it);
3. updates the CloudFormation stack and waits until the new API tasks are
   healthy (a failed rollout rolls back automatically);
4. builds the web app, uploads it to S3 and refreshes `index.html` in CloudFront.

The first deploy of an environment takes about 15 to 25 minutes, mostly CloudFront.
The app address is in the run summary and in the stack output `AppUrl`.

## Moving production data from Replit

Do this before the first production deploy, while you can still reach the Replit database.

1. Stop changes in the Replit app.
2. Copy the database into the Neon `production` branch (direct connection string):
   ```bash
   pg_dump --no-owner --no-acl -Fc "$REPLIT_DATABASE_URL" -f flowbuilder.dump
   ```
   ```bash
   pg_restore --no-owner --no-acl -d "$NEON_PRODUCTION_DIRECT_URL" flowbuilder.dump
   ```
3. Record the baseline migration as applied (the tables already exist):
   ```bash
   DATABASE_URL="$NEON_PRODUCTION_DIRECT_URL" pnpm --filter @workspace/db run migrate:mark-baseline
   ```
4. Run the production deploy. Its migration step then only applies newer migrations.
5. Copy uploaded files from Replit object storage into the production uploads
   bucket (stack output `UploadsBucketName`), keeping the same keys under
   `private/`, for example `private/tenants/<tenantId>/uploads/<fileId>`.
6. Users: import them into your Clerk production instance, including
   `public_metadata`. Then relink members, who are matched by Clerk user ID,
   to their new IDs. Run it once without `--apply` to review, then with it:
   ```bash
   DATABASE_URL="$NEON_PRODUCTION_DIRECT_URL" CLERK_SECRET_KEY=sk_live_... pnpm --filter @workspace/db run clerk:remap-user-ids
   ```
   ```bash
   DATABASE_URL="$NEON_PRODUCTION_DIRECT_URL" CLERK_SECRET_KEY=sk_live_... pnpm --filter @workspace/db run clerk:remap-user-ids -- --apply
   ```
7. Resend pending invitations from the app.

If there's no Replit data to keep, skip steps 1 to 3: the first deploy creates
the tables.

## Custom domain

1. Request an ACM certificate for the domain in **us-east-1** (CloudFront only
   accepts certificates from there) and validate it.
2. Set `DOMAIN_NAME` and `CERTIFICATE_ARN` on the environment. If the domain is
   in Route 53 in this account, also set `HOSTED_ZONE_ID` and the stack creates
   the DNS records. Otherwise point a CNAME at the stack output `DistributionDomainName`.
3. Deploy. The uploads bucket's browser CORS rule follows the domain automatically.

## HTTPS between CloudFront and the load balancer

By default CloudFront reaches the load balancer over HTTP. The load balancer
only accepts CloudFront's addresses (AWS managed prefix list) and a secret
header (Secrets Manager `flowbuilder/<env>/origin-verify`), so it can't be used
directly. To also encrypt that hop:

1. Create a DNS name such as `origin.flowbuilder.example.com` pointing at the
   stack output `LoadBalancerDnsName`.
2. Request an ACM certificate for it in **ap-southeast-1**.
3. Set `ORIGIN_DOMAIN_NAME` and `ORIGIN_CERTIFICATE_ARN`, then deploy.

## Operations

- **Logs:** CloudWatch log group `/flowbuilder/<env>/api`.
- **Alarms:** API 5xx errors, unhealthy tasks, sustained high CPU (`flowbuilder-<env>-*`).
- **Roll back:** run Actions > Deploy from the earlier commit (choose it under "Use workflow from").
  The image for that commit is reused.
- **Database restore:** Neon's point-in-time restore on the branch. The window
  is set in the Neon project settings; 1 day is the current setting. A restore
  covers the platform database and every company database on the branch.
  To restore one company only, restore the branch to a new branch and copy
  that company's database back with `pg_dump`/`pg_restore`.
- **Companies:** create, suspend and reactivate them in the platform console
  (`/platform`). Suspending keeps the data; deleting a company's database is a
  manual step on purpose (`DROP DATABASE fb_<name>; DROP ROLE fb_<name>_app;`
  as the owner, then remove its `platform_companies` row).
- **Scaling:** `DESIRED_COUNT` and `MAX_COUNT`. Tasks scale on CPU (target 60%).
- **Neon compute:** the project uses 1 CU with default scale-to-zero. For
  production, consider autoscaling (for example 0.5 to 2 CU) and turning
  scale-to-zero off, to avoid cold-start delays.

## Rough monthly cost per environment

Estimates only. Check current AWS and Neon pricing.

| Item | Staging (1 task) | Production (2 tasks) |
|---|---|---|
| Fargate (0.5 vCPU, 1 GB per task) | ~$18 | ~$36 |
| Load balancer | ~$18 | ~$20 |
| Public IPv4 addresses (load balancer + tasks) | ~$11 | ~$15 |
| CloudFront, S3, logs, Secrets Manager | ~$3 | ~$5–15 |
| Container Insights | none | ~$5 |
| Neon | usage-based | usage-based |
