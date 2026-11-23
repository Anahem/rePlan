# syntax=docker/dockerfile:1
# One image: Fastify API + built PWA. Build from the repo root:
#   docker compose up -d --build

# The full image already has python3, make and g++, which better-sqlite3 needs to
# compile its native module. The runtime stage uses the slim image (same Debian).
FROM node:22-bookworm AS build
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY apps/server/package.json apps/server/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build \
  && pnpm --filter @replan/server deploy --prod --legacy /out \
  && cp -r apps/web/dist /out/public

FROM node:22-bookworm-slim AS runtime
ARG GIT_COMMIT=""
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    DATA_DIR=/data \
    WEB_DIST=/app/public \
    GIT_COMMIT=$GIT_COMMIT
WORKDIR /app
COPY --from=build --chown=node:node /out ./
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# Migrations run on start (see apps/server/src/db/index.ts).
CMD ["node", "dist/index.js"]
