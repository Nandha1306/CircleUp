FROM node:24-bookworm-slim AS build
WORKDIR /src
COPY . .
RUN corepack enable && pnpm install --frozen-lockfile --filter circleup --filter @circleup/admin
RUN pnpm exec esbuild services/admin/src/server.ts --bundle --platform=node --format=esm --banner:js="import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);" --outfile=/out/server.mjs
RUN pnpm exec esbuild services/admin/src/photo-removal-worker.ts --bundle --platform=node --format=esm --banner:js="import {createRequire as bundleRequire} from 'node:module'; const require=bundleRequire(import.meta.url);" --outfile=/out/photo-removal-worker.mjs
RUN pnpm exec esbuild packages/events/service-migrate-cli.ts --bundle --platform=node --format=esm --banner:js="import {createRequire as bundleRequire} from 'node:module'; const require=bundleRequire(import.meta.url);" --outfile=/out/migrate.mjs
RUN node --check /out/migrate.mjs
RUN node --check /out/server.mjs && node --check /out/photo-removal-worker.mjs

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --chown=node:node --from=build /out/server.mjs /out/photo-removal-worker.mjs /out/migrate.mjs ./
ENV ADMIN_MIGRATIONS_DIR=/app/migrations
COPY --chown=node:node services/admin/migrations ./migrations
COPY --chown=node:node ["docs v2/internal.proto", "docs v2/valkey-events.schema.json", "docs v2/"]
USER node
EXPOSE 8111
CMD ["node", "server.mjs"]
