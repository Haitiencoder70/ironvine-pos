# -------------------------
# Stage 1: Build & Dependencies
# -------------------------
FROM node:22-alpine AS builder

WORKDIR /app

# Install openssl for Prisma
RUN apk add --no-cache openssl

# --- Build Backend ---
COPY backend/package*.json ./backend/
COPY backend/prisma ./backend/prisma/
RUN cd backend && npm ci --legacy-peer-deps

COPY backend/ ./backend/
RUN cd backend && npx prisma generate && npm run build

# --- Build Frontend ---
COPY frontend/package*.json ./frontend/
RUN cd frontend && npm ci --legacy-peer-deps

COPY frontend/ ./frontend/

# Accept environment variables from Render/Railway during build
ARG VITE_API_URL=/api
ARG VITE_SOCKET_URL=/
ARG VITE_CLERK_PUBLISHABLE_KEY
ARG CLERK_PUBLISHABLE_KEY
ARG VITE_APP_DOMAIN=printflowpos.com
ARG VITE_DEV_SUBDOMAIN
ARG VITE_ENABLE_TENANT_SUBDOMAINS=false
ARG VITE_DEPLOYMENT_PROFILE=saas
ARG VITE_AUTH_PROVIDER=clerk

# Set them as ENV so Vite picks them up during build
# Support both VITE_CLERK_PUBLISHABLE_KEY (Render style) and CLERK_PUBLISHABLE_KEY (legacy)
ENV VITE_API_URL=$VITE_API_URL
ENV VITE_SOCKET_URL=$VITE_SOCKET_URL
ENV VITE_CLERK_PUBLISHABLE_KEY=${VITE_CLERK_PUBLISHABLE_KEY:-$CLERK_PUBLISHABLE_KEY}
ENV VITE_APP_DOMAIN=$VITE_APP_DOMAIN
ENV VITE_DEV_SUBDOMAIN=$VITE_DEV_SUBDOMAIN
ENV VITE_ENABLE_TENANT_SUBDOMAINS=$VITE_ENABLE_TENANT_SUBDOMAINS
ENV VITE_DEPLOYMENT_PROFILE=$VITE_DEPLOYMENT_PROFILE
ENV VITE_AUTH_PROVIDER=$VITE_AUTH_PROVIDER

RUN cd frontend && npm run build

# Runtime dependencies only. Migration tooling runs in the protected release job.
RUN cd backend && npm prune --omit=dev

# -------------------------
# Stage 2: Production Runtime
# -------------------------
FROM node:22-alpine AS runner

WORKDIR /app

# PostgreSQL client supports scheduled verified backups; tini forwards shutdown signals.
RUN apk add --no-cache openssl postgresql-client tini

# Set environment
ENV NODE_ENV=production

# Copy built backend
COPY --chown=node:node --from=builder /app/backend/package*.json ./backend/
COPY --chown=node:node --from=builder /app/backend/node_modules ./backend/node_modules
COPY --chown=node:node --from=builder /app/backend/dist ./backend/dist
COPY --chown=node:node --from=builder /app/backend/prisma ./backend/prisma

# Copy built frontend
COPY --chown=node:node --from=builder /app/frontend/dist ./frontend/dist

# Expose port
EXPOSE 3001

# Start the server using the backend directory
WORKDIR /app/backend
USER node
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/index.js"]
