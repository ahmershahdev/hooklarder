FROM node:24.24.0-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6 AS build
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

FROM gcr.io/distroless/nodejs24-debian13:nonroot@sha256:5fdb66b60fd1637afb585b529db7d4a3c58df77d6deecae93e6fb918844497fe
LABEL org.opencontainers.image.source="https://github.com/ahmershahdev/hooklarder" \
      org.opencontainers.image.licenses="Apache-2.0" \
      org.opencontainers.image.url="https://hooklarder.ahmershah.dev/"
ENV NODE_ENV=production PATH=/nodejs/bin:/usr/bin:/bin
WORKDIR /app
COPY --from=build --chown=1000:1000 /app/package.json ./
COPY --chown=1000:1000 LICENSE ./LICENSE
COPY --from=build --chown=1000:1000 /app/node_modules ./node_modules
COPY --from=build --chown=1000:1000 /app/dist ./dist
USER 1000:1000
ENTRYPOINT []
CMD ["node", "dist/services/intake/main.js"]
