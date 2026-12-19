# Build stage
FROM oven/bun:1.5.0 AS base
WORKDIR /usr/src/app

# Install dependencies (root + the frontend package, which owns the UI deps)
COPY package.json bun.lock ./
COPY frontend/package.json frontend/bun.lock ./frontend/
RUN bun install --frozen-lockfile

# Copy source code
COPY backend/ ./backend/
COPY frontend/ ./frontend/
COPY db/ ./db/
COPY clickhouse/ ./clickhouse/
COPY shared/ ./shared/
COPY tsconfig.json bunfig.toml ./

RUN bun run build

# Drizzle reads db/migrations from disk at runtime, relative to the bundle
# directory
RUN cp -r db/migrations dist/migrations

# Production stage
FROM oven/bun:1.5.0-slim
WORKDIR /usr/src/app

COPY --from=base /usr/src/app/dist ./

# Set environment
ENV NODE_ENV=production
ENV PORT=31337

EXPOSE 31337

# Container liveness — the API has no health endpoint, so the root redirect
# to the UI is the liveness signal.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["bun", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 31337) + '/', { redirect: 'manual' }).then((r) => process.exit(r.status < 400 ? 0 : 1)).catch(() => process.exit(1))"]

# Run the server
CMD ["bun", "index.js"]
