# Keep the Node version in step with .nvmrc.
FROM node:26.15.1-slim AS build
WORKDIR /app
# Manifests first, so a source change does not reinstall every dependency.
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
# The other scripts are development tools. This one fills the dashboard of a demo deployment.
COPY scripts/seed-demo.ts ./scripts/
COPY scripts/lib/demoRecords.ts ./scripts/lib/
RUN npm run build && npm prune --omit=dev

FROM node:26.15.1-slim
ENV NODE_ENV=production
WORKDIR /app
# Files stay owned by root, so the process cannot rewrite its own code.
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY config ./config
USER node
EXPOSE 8888
# Liveness only. The slim image has no curl, but Node can make the request itself.
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT || 8888}/api/health`).then((res) => process.exit(res.ok ? 0 : 1), () => process.exit(1))"]
# Not "npm start": npm would be the process that receives SIGTERM, not the server.
CMD ["node", "dist/src/server.js"]
