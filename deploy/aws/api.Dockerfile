# FlowBuilder API image for AWS (ECS Fargate).
# Build from the repository root:
#   docker build -f deploy/aws/api.Dockerfile -t flowbuilder-api .

FROM node:24-bookworm-slim AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable && corepack prepare pnpm@10.28.0 --activate
WORKDIR /repo

# Install dependencies first so this layer is cached when only source changes.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY artifacts/api-server/package.json artifacts/api-server/
COPY lib/api-zod/package.json lib/api-zod/
COPY lib/db/package.json lib/db/
COPY lib/workflow-expressions/package.json lib/workflow-expressions/
RUN pnpm install --frozen-lockfile --filter @workspace/api-server...

COPY tsconfig.base.json tsconfig.json ./
COPY lib/api-zod lib/api-zod
COPY lib/db lib/db
COPY lib/workflow-expressions lib/workflow-expressions
COPY artifacts/api-server artifacts/api-server
RUN NODE_ENV=production pnpm --filter @workspace/api-server run build

# Production dependencies only. The bundle loads @aws-sdk/* from
# node_modules at runtime.
RUN pnpm --filter @workspace/api-server deploy --prod --legacy /out \
 && cp -r artifacts/api-server/dist /out/dist \
 && cp -r lib/db/drizzle /out/migrations

FROM node:24-bookworm-slim AS runtime
# Workspace migrations, applied by the API to each company database.
ENV NODE_ENV=production PORT=8080 TENANT_MIGRATIONS_DIR=/app/migrations
WORKDIR /app
COPY --from=build --chown=node:node /out ./
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--enable-source-maps", "dist/index.mjs"]
