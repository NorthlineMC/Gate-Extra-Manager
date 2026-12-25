# syntax=docker/dockerfile:1

FROM node:24-slim AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY server/package.json server/
COPY web/package.json web/

# Skip postinstall until workspace sources are copied below
RUN npm ci --ignore-scripts

COPY packages/shared packages/shared
COPY server server
COPY web web

RUN npm run build

FROM node:24-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3001 \
    DATA_DIR=/app/data \
    GATE_MANAGER_DATA_DIR=/app/data

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates git tar \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 10001 gate \
    && useradd --system --uid 10001 --gid gate --home-dir /app --shell /sbin/nologin gate \
    && mkdir -p /app/data/bin /app/data/backups /app/data/logs /app/data/instances /app/data/temp \
    && chown -R gate:gate /app

COPY --from=builder --chown=gate:gate /app/package.json ./
COPY --from=builder --chown=gate:gate /app/node_modules ./node_modules
COPY --from=builder --chown=gate:gate /app/packages/shared/package.json ./packages/shared/
COPY --from=builder --chown=gate:gate /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder --chown=gate:gate /app/server/package.json ./server/
COPY --from=builder --chown=gate:gate /app/server/dist ./server/dist
COPY --from=builder --chown=gate:gate /app/web/dist ./web/dist

USER gate

VOLUME ["/app/data"]
EXPOSE 3001 25565

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3001) + '/api/v1/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server/dist/index.js"]
