# syntax=docker/dockerfile:1

# ---------- build ----------
FROM node:22-alpine AS build
WORKDIR /build

COPY backend/package.json backend/package-lock.json ./backend/
RUN cd backend && npm ci --no-audit --no-fund

COPY frontend/package.json frontend/package-lock.json ./frontend/
RUN cd frontend && npm ci --no-audit --no-fund

COPY backend ./backend
COPY frontend ./frontend

RUN cd backend && npm run build && cd ../frontend && npm run build

# ---------- runtime ----------
FROM node:22-alpine

# git + ssh-client for optional Git sync, tzdata for correct timestamps.
RUN apk add --no-cache git openssh-client ca-certificates tzdata \
  && update-ca-certificates

ENV NODE_ENV=production \
    KH_ROOT=/app \
    KH_CONFIG=/app/config/config.yaml \
    TZ=Asia/Shanghai

WORKDIR /app

COPY --from=build /build/backend/package.json ./backend/package.json
COPY --from=build /build/backend/package-lock.json ./backend/package-lock.json
RUN cd backend && npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

COPY --from=build /build/backend/dist ./backend/dist
COPY --from=build /build/frontend/dist ./frontend/dist
COPY config/config.example.yaml ./config/config.example.yaml
COPY config/prompts ./config/prompts
COPY config/skills ./config/skills
COPY docs ./docs

# Runtime data and user content are mounted as volumes; keep the tree writable
# only where needed and run as the unprivileged node user.
RUN mkdir -p /app/data /app/knowledge /app/config \
  && chown -R node:node /app/data /app/config /app/knowledge

USER node

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/api/v1/health || exit 1

CMD ["node", "backend/dist/index.js"]
