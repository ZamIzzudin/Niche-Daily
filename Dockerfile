# Niche Daily — single image (API + Web UI)

FROM node:20-bookworm-slim AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 \
    NPM_CONFIG_FETCH_RETRIES=5 \
    NPM_CONFIG_UPDATE_NOTIFIER=false
# Do NOT set NODE_ENV=production in base.
# Build stages need devDependencies (typescript, next, tailwind, etc).

# ---------- deps: server (with dev for tsc) ----------
FROM base AS server-build-deps
COPY package.json package-lock.json ./
RUN npm ci

# ---------- deps: server (prod only, tanpa unduh ulang) ----------
FROM server-build-deps AS server-deps
RUN npm prune --omit=dev

# ---------- deps: web (needs devDeps for next build) ----------
FROM base AS web-deps
WORKDIR /app/web
COPY web/package.json web/package-lock.json ./
# Force install of ALL deps including devDependencies for next build
RUN npm ci --include=dev

# ---------- build server ----------
FROM base AS server-build
COPY --from=server-build-deps /app/node_modules ./node_modules
COPY package.json package-lock.json* tsconfig.json ./
COPY server ./server
COPY shared ./shared
RUN npm run build:server

# ---------- build web ----------
FROM base AS web-build
COPY --from=web-deps /app/web/node_modules ./web/node_modules
COPY web ./web
COPY shared ./shared
WORKDIR /app/web
# Bake API rewrite destination into Next production build.
# Runtime env alone is NOT enough: next.config rewrites() run at build time.
ENV NODE_ENV=production \
    API_PORT=4000 \
    BACKEND_PORT=4000
RUN npm run build

# ---------- runtime ----------
FROM base AS runtime
WORKDIR /app
ENV NODE_ENV=production

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    tini \
    curl \
    chromium \
  && rm -rf /var/lib/apt/lists/* \
  && ln -sf /usr/bin/chromium /usr/local/bin/niche-chromium

# Search via browser CDP pakai chromium dalam container
ENV CHROME_EXEC=/usr/bin/chromium \
    BROWSER_SEARCH=auto

# server runtime deps + build output
COPY --from=server-deps /app/node_modules ./node_modules
COPY --from=server-build /app/dist ./dist
COPY package.json package-lock.json* ./
# Seed/maintenance scripts (e.g. node scripts/seed-persona.js inside container)
COPY scripts ./scripts
COPY persona ./persona

# web runtime
COPY --from=web-build /app/web/.next ./web/.next
COPY --from=web-build /app/web/package.json ./web/package.json
COPY --from=web-build /app/web/next.config.js ./web/next.config.js
COPY --from=web-build /app/web/node_modules ./web/node_modules

COPY docker/start.sh ./start.sh
RUN sed -i 's/\r$//' ./start.sh \
  && chmod +x ./start.sh \
  && mkdir -p /app/whatsapp_auth

# Public entry is WEB on 3000 (Dokploy-friendly).
# API is internal-only on 4000.
EXPOSE 3000
VOLUME ["/app/whatsapp_auth"]

ENV PORT=4000 \
    API_PORT=4000 \
    WEB_PORT=3000 \
    WHATSAPP_AUTH_DIR=/app/whatsapp_auth \
    NODE_ENV=production

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["./start.sh"]
