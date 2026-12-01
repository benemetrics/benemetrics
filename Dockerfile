# Build stage - bundle the app with Bun (backend + frontend HTML import)
FROM oven/bun:1 AS base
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

# Public OIDC settings are inlined into the SPA bundle. They are public
# identifiers (issuer/client id), never secrets. Pass them as build args so a
# production image can authenticate without a runtime config endpoint.
ARG OIDC_ISSUER
ARG OIDC_CLIENT_ID
ARG OIDC_SCOPES
ARG OIDC_ALLOW_INSECURE_HTTP
ARG NATS_WS_URL
RUN OIDC_ISSUER="$OIDC_ISSUER" \
    OIDC_CLIENT_ID="$OIDC_CLIENT_ID" \
    OIDC_SCOPES="$OIDC_SCOPES" \
    OIDC_ALLOW_INSECURE_HTTP="$OIDC_ALLOW_INSECURE_HTTP" \
    NATS_WS_URL="$NATS_WS_URL" \
    bun run build

# Drizzle reads db/migrations and the PGlite fallback loads its WASM/data
# assets from disk at runtime, relative to the bundle directory
RUN cp -r db/migrations dist/migrations \
 && cp node_modules/@electric-sql/pglite/dist/pglite.data \
       node_modules/@electric-sql/pglite/dist/pglite.wasm \
       node_modules/@electric-sql/pglite/dist/initdb.wasm \
       dist/

# Production stage
FROM oven/bun:1-slim
WORKDIR /usr/src/app

# The HTML manifest resolves asset paths relative to the working directory,
# so the dist contents are copied into WORKDIR (per bun fullstack docs)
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
