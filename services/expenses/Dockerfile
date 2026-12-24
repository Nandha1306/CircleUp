FROM node:24-bookworm-slim AS build
WORKDIR /src
COPY . .
RUN corepack enable && pnpm install --frozen-lockfile --filter circleup --filter @circleup/expenses
RUN pnpm exec esbuild services/expenses/src/server.ts services/expenses/src/migrate.ts --bundle --platform=node --format=esm --banner:js="import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);" --outdir=/out --out-extension:.js=.mjs
RUN pnpm exec esbuild packages/events/producer-worker.ts --bundle --platform=node --format=esm --banner:js="import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);" --outdir=/out --out-extension:.js=.mjs

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
ENV EXPENSES_MIGRATIONS_DIR=/app/migrations
COPY --chown=node:node --from=build /out/ ./
COPY --chown=node:node services/expenses/migrations ./migrations
COPY --chown=node:node ["docs v2/internal.proto", "docs v2/internal.proto"]
COPY --chown=node:node ["docs v2/openapi.json", "docs v2/openapi.json"]
COPY --chown=node:node ["docs v2/valkey-events.schema.json", "docs v2/valkey-events.schema.json"]
USER node
EXPOSE 8108
CMD ["node", "server.mjs"]
