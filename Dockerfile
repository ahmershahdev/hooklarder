FROM node:24.24.0-alpine3.24@sha256:0a86784c21bbebb1d901d01fcfb06659da580c0d7e81a712d93e4fa2fb3a89f0 AS build
WORKDIR /app
COPY package*.json tsconfig*.json ./
COPY packages/config/package.json ./packages/config/
COPY packages/schema/package.json ./packages/schema/
COPY packages/storage/package.json ./packages/storage/
COPY services/intake/package.json ./services/intake/
COPY services/courier/package.json ./services/courier/
COPY services/api/package.json ./services/api/
COPY services/web/package.json ./services/web/
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts
COPY packages ./packages
COPY services ./services
RUN --mount=type=cache,target=/root/.npm npm run build && npm prune --omit=dev --ignore-scripts

FROM node:24.24.0-alpine3.24@sha256:0a86784c21bbebb1d901d01fcfb06659da580c0d7e81a712d93e4fa2fb3a89f0
RUN apk upgrade --no-cache && \
    rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx \
      /usr/local/lib/node_modules/corepack /usr/local/bin/corepack \
      /opt/yarn* /usr/local/bin/yarn /usr/local/bin/yarnpkg
LABEL org.opencontainers.image.source="https://github.com/ahmershahdev/hooklarder" \
      org.opencontainers.image.licenses="Apache-2.0" \
      org.opencontainers.image.url="https://ahmershahdev.github.io/hooklarder/"
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /app/package.json ./
COPY --chown=node:node LICENSE ./LICENSE
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
USER node
CMD ["node", "dist/services/intake/main.js"]
