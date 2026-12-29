# All three programs in one container, for hosts such as Render's free plan.
# On your own computer use docker-compose.yml, which runs them separately.
FROM node:22-bookworm-slim AS api
WORKDIR /app
COPY api/package*.json ./
RUN npm ci
COPY api/ ./
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim AS web
ENV API_URL=http://127.0.0.1:4000 NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
COPY web/package*.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY intelligence/requirements.txt intelligence/
RUN python3 -m venv /venv && /venv/bin/pip install --no-cache-dir -r intelligence/requirements.txt
COPY intelligence/app intelligence/app
COPY db db
COPY --from=api /app/node_modules api/node_modules
COPY --from=api /app/dist api/dist
COPY api/package.json api/
COPY --from=web /app/.next/standalone web/
COPY --from=web /app/.next/static web/.next/static
COPY start-all.sh .
ENV NODE_ENV=production INLINE_WORKER=true MIGRATIONS_DIR=/app/db/migrations INTELLIGENCE_URL=http://127.0.0.1:8000 PORT=3000
USER node
EXPOSE 3000
CMD ["bash", "start-all.sh"]
