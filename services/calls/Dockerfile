FROM node:24-bookworm-slim AS build
WORKDIR /src
COPY . .
RUN corepack enable && pnpm install --frozen-lockfile --filter circleup --filter @circleup/calls
RUN pnpm exec esbuild services/calls/src/server.ts --bundle --platform=node --format=esm --banner:js="import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);" --outfile=/out/server.mjs
RUN pnpm exec esbuild packages/events/producer-worker.ts packages/events/domain-cli.ts --bundle --platform=node --format=esm --banner:js="import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);" --outdir=/out

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
ENV CALLS_MIGRATIONS_DIR=/app/migrations
COPY --chown=node:node --from=build /out/server.mjs ./
COPY --chown=node:node --from=build /out/producer-worker.js ./publisher.mjs
COPY --chown=node:node --from=build /out/domain-cli.js ./migrate.mjs
COPY --chown=node:node services/calls/migrations ./migrations
COPY --chown=node:node ["docs v2/internal.proto", "docs v2/internal.proto"]
COPY --chown=node:node ["docs v2/valkey-events.schema.json", "docs v2/valkey-events.schema.json"]
USER node
EXPOSE 8109 9109
CMD ["node", "server.mjs"]
