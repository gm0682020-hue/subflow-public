FROM node:22-slim AS builder

RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/server/package.json packages/server/package.json
COPY packages/web-miniapp/package.json packages/web-miniapp/package.json
COPY packages/web-admin/package.json packages/web-admin/package.json

RUN npm ci

COPY packages packages
COPY infra infra
COPY tools tools

RUN npm run build

FROM node:22-slim AS runner

RUN apt-get update && apt-get install -y --no-install-recommends sqlite3 ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && groupadd --system subflow \
  && useradd --system --gid subflow --create-home --home-dir /home/subflow --shell /usr/sbin/nologin subflow

WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/server/package.json packages/server/package.json
COPY packages/web-miniapp/package.json packages/web-miniapp/package.json
COPY packages/web-admin/package.json packages/web-admin/package.json

RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
  && npm ci --omit=dev --workspace=@subflow/server --include-workspace-root \
  && npm cache clean --force \
  && apt-get purge -y --auto-remove python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

COPY --from=builder /app/packages/server/dist packages/server/dist
COPY --from=builder /app/packages/server/drizzle packages/server/drizzle
COPY --from=builder /app/packages/web-miniapp/dist packages/web-miniapp/dist
COPY --from=builder /app/packages/web-admin/dist packages/web-admin/dist

RUN mkdir -p /var/lib/subflow/receipts /var/lib/subflow/backups \
  && chown -R subflow:subflow /var/lib/subflow /app

USER subflow

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATABASE_PATH=/var/lib/subflow/app.db \
    RECEIPTS_DIR=/var/lib/subflow/receipts \
    BACKUP_DIR=/var/lib/subflow/backups \
    BACKUP_STATUS_FILE=/var/lib/subflow/last-backup.json \
    SERVE_STATIC_FRONTENDS=true

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/internal/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["sh", "-c", "node packages/server/dist/db/migrate.js && exec node packages/server/dist/index.js"]
