# syntax=docker/dockerfile:1.7

# -----------------------------------------------------------------------------
# Base image: Node 22 Debian Bookworm Slim (glibc) for 1:1 ABI parity with
# package-lock.json native prebuilds (@next/swc, @tailwindcss/oxide,
# lightningcss, sharp/libvips).
# -----------------------------------------------------------------------------
FROM node:22-bookworm-slim AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl libvips42 \
  && rm -rf /var/lib/apt/lists/*

# -----------------------------------------------------------------------------
# Stage 1: Full dependencies for Next.js production build & esbuild compilation
# -----------------------------------------------------------------------------
FROM base AS deps
COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi

# -----------------------------------------------------------------------------
# Stage 2: Production-only runtime dependencies (excludes devDependencies like
# eslint, typescript, esbuild) so both Next.js standalone and BullMQ worker /
# migration scripts have complete native & Lua asset access.
# -----------------------------------------------------------------------------
FROM base AS prod-deps
COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi \
  && npm cache clean --force

# -----------------------------------------------------------------------------
# Stage 3: Build Next.js standalone server + compile migrate.cjs & worker.mjs
# Separate RUN steps ensure BuildKit logs immediately pinpoint any failure.
# -----------------------------------------------------------------------------
FROM base AS builder
ARG NODE_BUILD_HEAP_MB=4096
ARG LOC_AL_BUILD_REVISION=unknown
ENV NODE_ENV=production
ENV LOCAL_DOCKER_BUILD=true
ENV LOC_AL_BUILD_REVISION=${LOC_AL_BUILD_REVISION}
ENV NODE_OPTIONS="--max-old-space-size=${NODE_BUILD_HEAP_MB}"
COPY --from=deps /app/node_modules ./node_modules
COPY . .

RUN npm run build

RUN mkdir -p /app/dist-runtime \
  && npx --no-install esbuild src/db/migrate.ts \
    --bundle \
    --platform=node \
    --target=node22 \
    --format=cjs \
    --packages=external \
    --tsconfig=tsconfig.json \
    --outfile=/app/dist-runtime/migrate.cjs

RUN npx --no-install esbuild src/worker/index.ts \
  --bundle \
  --platform=node \
  --target=node22 \
  --format=esm \
  --packages=external \
  --tsconfig=tsconfig.json \
  --banner:js="import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" \
  --outfile=/app/dist-runtime/worker.mjs

# -----------------------------------------------------------------------------
# Stage 4: Minimal non-root production runner
# -----------------------------------------------------------------------------
FROM base AS runner
ARG LOC_AL_BUILD_REVISION=unknown
LABEL org.opencontainers.image.source="https://github.com/GeneYuus/loc.al"
ENV NODE_ENV=production
ENV LOC_AL_BUILD_REVISION=${LOC_AL_BUILD_REVISION}
ENV PORT=3080
ENV HOSTNAME=0.0.0.0
ENV TZ=America/New_York
ENV MEDIA_ROOT=/data/media
ENV NODE_OPTIONS="--max-old-space-size=2048"

# Create non-root `nextjs` user and prepare writable `/data/media`
RUN groupadd --system --gid 1001 nodejs \
  && useradd --system --uid 1001 --gid nodejs nextjs \
  && mkdir -p /data/media /app/public /app/.next \
  && chown -R nextjs:nodejs /data/media /app

# Runtime dependencies + standalone Next.js server + static assets + worker bundles
COPY --from=prod-deps --chown=nextjs:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=nextjs:nodejs /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/dist-runtime ./dist-runtime

# Normalize CRLF -> LF on entrypoint.sh so Windows git checkouts never fail on Linux
COPY --chown=nextjs:nodejs docker/entrypoint.sh /app/entrypoint.sh
RUN sed -i 's/\r$//' /app/entrypoint.sh && chmod 0755 /app/entrypoint.sh

USER nextjs

# Build-time Node 22 runtime smoke test: fail CI immediately if worker.mjs or
# migrate.cjs ever breaks ESM/CJS resolution or pulls in next/server / server-only.
RUN node --input-type=module -e "const w = await import('/app/dist-runtime/worker.mjs'); if (typeof w.createArenaBridgeWorker !== 'function') throw new Error('worker.mjs missing createArenaBridgeWorker');" \
  && node -e "const m = require('/app/dist-runtime/migrate.cjs'); if (typeof m.runStartupMigration !== 'function') throw new Error('migrate.cjs missing runStartupMigration');"

EXPOSE 3080

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3080/api/health >/dev/null || exit 1

ENTRYPOINT ["/app/entrypoint.sh"]
