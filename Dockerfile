# Build stage
FROM oven/bun:1.5.0 AS base
WORKDIR /usr/src/app

# Read bunfig.toml during install so a Bun peer cannot shadow the image's Bun.
COPY package.json bun.lock bunfig.toml ./
COPY frontend/package.json frontend/bun.lock ./frontend/
RUN bun install --frozen-lockfile

# Copy source code
COPY backend/ ./backend/
COPY frontend/ ./frontend/
COPY db/ ./db/
COPY clickhouse/ ./clickhouse/
COPY shared/ ./shared/
COPY scripts/build.ts ./scripts/build.ts
COPY tsconfig.json ark.json ./

RUN bun run build

# Production stage
FROM oven/bun:1.5.0-slim
WORKDIR /usr/src/app

COPY --from=base /usr/src/app/dist/benemetrics-api /usr/src/app/dist/benemetrics-consumer /usr/src/app/dist/benemetrics-ingest ./

# Keep the command names used by existing Helm releases. The base image
# executes commands on PATH directly.
RUN ln -s /usr/src/app/benemetrics-api /usr/local/bin/index.js && \
    ln -s /usr/src/app/benemetrics-consumer /usr/local/bin/consumer-entry.js && \
    ln -s /usr/src/app/benemetrics-ingest /usr/local/bin/ingest-entry.js

# Set environment
ENV NODE_ENV=production
ENV PORT=31337

EXPOSE 31337

# Check that the API can render the UI.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["bun", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 31337) + '/', { redirect: 'manual' }).then((r) => process.exit(r.status < 400 ? 0 : 1)).catch(() => process.exit(1))"]

# Run the server
CMD ["./benemetrics-api"]
