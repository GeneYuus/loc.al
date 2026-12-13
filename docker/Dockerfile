# syntax=docker/dockerfile:1.7

# -----------------------------------------------------------------------------
# Base image: Node 22 Alpine with sharp/libvips native runtime compatibility
# -----------------------------------------------------------------------------
FROM node:22-alpine AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
RUN apk add --no-cache libc6-compat vips

# -----------------------------------------------------------------------------
# Stage 1: Full dependencies for Next.js production build & esbuild compilation
# -----------------------------------------------------------------------------
FROM base AS deps
COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi

# -----------------------------------------------------------------------------
# Stage 2: Production-only runtime dependencies (excludes devDependencies like
# eslint, typescript, firebase-tools) so both Next.js standalone and BullMQ
# worker/migration scripts have complete native & Lua asset access.
# -----------------------------------------------------------------------------
FROM base AS prod-deps
COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi \
  && npm cache clean --force

# -----------------------------------------------------------------------------
# Stage 3: Build Next.js standalone server + compile migrate.cjs & worker.cjs
# -----------------------------------------------------------------------------
FROM base AS builder
ARG NODE_BUILD_HEAP_MB=4096
ENV NODE_ENV=production
ENV LOCAL_DOCKER_BUILD=true
ENV NODE_OPTIONS="--max-old-space-size=${NODE_BUILD_HEAP_MB}"
COPY --from=deps /app/node_modules ./node_modules
COPY . .

RUN npm run build \
  && mkdir -p /app/dist-runtime \
  && npx --no-install esbuild src/db/migrate.ts \
    --bundle \
    --platform=node \
    --target=node22 \
    --format=cjs \
    --packages=external \
    --tsconfig=tsconfig.json \
    --outfile=/app/dist-runtime/migrate.cjs \
  && npx --no-install esbuild src/worker/index.ts \
    --bundle \
    --platform=node \
    --target=node22 \
    --format=cjs \
    --packages=external \
    --tsconfig=tsconfig.json \
    --outfile=/app/dist-runtime/worker.cjs

# -----------------------------------------------------------------------------
# Stage 4: Minimal non-root production runner
# -----------------------------------------------------------------------------
FROM base AS runner
ENV NODE_ENV=production
ENV PORT=3080
ENV HOSTNAME=0.0.0.0
ENV TZ=America/New_York
ENV MEDIA_ROOT=/data/media
ENV NODE_OPTIONS="--max-old-space-size=2048"

# Create non-root `nextjs` user and prepare writable `/data/media`
RUN addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 --ingroup nodejs nextjs \
  && mkdir -p /data/media /app/public /app/.next \
  && chown -R nextjs:nodejs /data/media /app

# Runtime dependencies + standalone Next.js server + static assets + worker bundles
COPY --from=prod-deps --chown=nextjs:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=nextjs:nodejs /app/public ./public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/dist-runtime ./dist-runtime

# Normalize CRLF -> LF on entrypoint.sh so Windows git checkouts never fail on Alpine
COPY --chown=nextjs:nodejs docker/entrypoint.sh /app/entrypoint.sh
RUN sed -i 's/\r$//' /app/entrypoint.sh && chmod 0755 /app/entrypoint.sh

USER nextjs

EXPOSE 3080

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3080/api/health >/dev/null || exit 1

ENTRYPOINT ["/app/entrypoint.sh"]
