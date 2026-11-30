FROM node:24-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/engine/package.json packages/engine/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/platform/package.json apps/platform/package.json
RUN npm ci --ignore-scripts

FROM dependencies AS web-build
COPY apps/shared apps/shared
COPY packages/engine packages/engine
COPY apps/web apps/web
COPY apps/platform apps/platform
COPY tsconfig.base.json ./
RUN npm run build --workspace @netforge/platform
RUN npm run build --workspace @netforge/web

FROM dependencies AS platform
COPY apps/shared apps/shared
COPY apps/platform apps/platform
COPY apps/web/src/bridge apps/web/src/bridge
COPY apps/web/src/security/model.ts apps/web/src/security/model.ts
COPY apps/web/src/classroom/room-protocol.ts apps/web/src/classroom/room-protocol.ts
COPY packages/engine packages/engine
COPY tsconfig.base.json ./
RUN npm run build --workspace @netforge/platform
RUN mkdir -p /data/artifacts && chown -R node:node /data
USER node
EXPOSE 4000
CMD ["node", "apps/platform/src/server.ts"]

FROM node:24-bookworm-slim AS grader
WORKDIR /app
COPY --from=platform /app/apps/platform/dist/grader.mjs /app/grader.mjs
COPY --from=platform /app/apps/platform/dist/engine-build.json /app/engine-build.json
USER 65532:65532
ENTRYPOINT ["node", "--max-old-space-size=768", "/app/grader.mjs"]

FROM docker:29-cli AS docker-cli

FROM platform AS dispatcher
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
# This infrastructure service alone can talk to the host Docker daemon.
USER node
EXPOSE 4002
CMD ["node", "apps/platform/src/dispatcher.ts"]

FROM caddy:2-alpine AS web
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=web-build /app/apps/web/dist /srv
EXPOSE 8080
