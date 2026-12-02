# boxset dashboard: API + UI + `boxset prepare`. Build from the repo root:
#   docker build -f apps/dashboard/Dockerfile -t ghcr.io/kongotron/boxset-dashboard .

# docker CLI + compose plugin: static binaries from Docker's official image, any arch.
FROM docker:29-cli AS dockercli

FROM node:24-bookworm-slim AS build
WORKDIR /src
# Manifests first so the npm layer is cached until dependencies change.
COPY package.json package-lock.json ./
COPY packages/catalog/package.json packages/catalog/
COPY apps/dashboard/package.json apps/dashboard/
COPY apps/dashboard/ui/package.json apps/dashboard/ui/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund -w @boxset/catalog -w @boxset/dashboard -w @boxset/dashboard-ui
COPY packages/catalog packages/catalog
COPY apps/dashboard apps/dashboard
RUN npm run build:server -w @boxset/dashboard \
 && npm run build -w @boxset/dashboard-ui

FROM node:24-bookworm-slim
ARG VERSION=dev
ENV NODE_ENV=production \
    BOXSET_VERSION=$VERSION \
    BOXSET_PRESETS=/app/presets \
    BOXSET_UI=/app/ui
COPY --from=dockercli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=dockercli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose
WORKDIR /app
# The server is one bundled file (catalog, hono and yaml included): no node_modules needed.
COPY --from=build /src/apps/dashboard/dist /app/dist
COPY --from=build /src/apps/dashboard/ui/dist /app/ui
COPY presets /app/presets
RUN rm -rf /app/presets/raw && docker --version && docker compose version
LABEL org.opencontainers.image.source="https://github.com/kongotron/boxset" \
      org.opencontainers.image.description="boxset dashboard: wires up and looks after a home media stack"
EXPOSE 8484
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8484/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
ENTRYPOINT ["node", "/app/dist/cli.js"]
CMD ["serve"]
