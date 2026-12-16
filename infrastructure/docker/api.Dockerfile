# syntax=docker/dockerfile:1.7
# SuiTrade Africa API, worker and migration job. One Dockerfile, three targets:
#   docker build -f infrastructure/docker/api.Dockerfile --target api     -t suitrade-api .
#   docker build -f infrastructure/docker/api.Dockerfile --target worker  -t suitrade-worker .
#   docker build -f infrastructure/docker/api.Dockerfile --target migrate -t suitrade-migrate .
# No secrets are baked in: .env files are excluded by .dockerignore and every setting comes from
# the runtime environment.

ARG NODE_IMAGE=node:22-bookworm-slim

FROM ${NODE_IMAGE} AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN apt-get update -y && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
RUN corepack enable && corepack prepare pnpm@10.23.0 --activate
WORKDIR /app

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc tsconfig.base.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/validation/package.json packages/validation/package.json
COPY packages/types/package.json packages/types/package.json
RUN pnpm install --frozen-lockfile --filter @suitrade/api...

FROM deps AS build
COPY packages packages
COPY apps/api apps/api
RUN pnpm --filter @suitrade/api db:generate \
 && pnpm --filter @suitrade/api build \
 && pnpm --filter @suitrade/api deploy --prod --legacy /out

# Runtime: production dependencies and the bundle only. No compiler, no dev tools, no source.
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out/package.json ./package.json
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /app/apps/api/dist ./dist
COPY --from=build /app/apps/api/prisma/migrations ./prisma/migrations
# Files stay owned by root and read-only to the app user. Only document storage is writable.
RUN mkdir -p /app/.private-documents && chown node:node /app/.private-documents && chmod 700 /app/.private-documents
ENV DOCUMENT_STORAGE_DIR=/app/.private-documents
USER node

FROM runtime AS api
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--enable-source-maps", "dist/server.js"]

FROM runtime AS worker
CMD ["node", "--enable-source-maps", "dist/worker.js"]

# Applies reviewed migrations with `prisma migrate deploy`. It never resets or drops anything.
FROM deps AS migrate
COPY apps/api/prisma apps/api/prisma
COPY apps/api/prisma7.config.ts apps/api/prisma7.config.ts
RUN chown -R node:node /app/apps/api
USER node
WORKDIR /app/apps/api
CMD ["pnpm", "exec", "prisma", "migrate", "deploy", "--config", "prisma7.config.ts"]
