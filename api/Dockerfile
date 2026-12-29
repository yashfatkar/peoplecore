FROM node:22-bookworm-slim AS build
WORKDIR /app/api
COPY api/package*.json ./
RUN npm ci
COPY api/ ./
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
ENV NODE_ENV=production MIGRATIONS_DIR=/app/db/migrations
WORKDIR /app/api
COPY --from=build /app/api/node_modules ./node_modules
COPY --from=build /app/api/dist ./dist
COPY api/package.json ./
COPY db /app/db
USER node
EXPOSE 4000
CMD ["node", "dist/server.js"]
