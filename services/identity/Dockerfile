FROM node:24-bookworm-slim AS build
WORKDIR /src
COPY . .
# The bundle imports pg from Identity's workspace, so install that workspace as well as build tools.
RUN corepack enable && pnpm install --frozen-lockfile --filter circleup --filter @circleup/identity
RUN pnpm exec esbuild services/identity/src/server.ts --bundle --platform=node --format=esm --banner:js="import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);" --outfile=/out/server.mjs
RUN pnpm exec esbuild services/identity/src/events/worker.ts --bundle --platform=node --format=esm --banner:js="import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);" --outfile=/out/publisher.mjs
RUN pnpm exec esbuild services/identity/src/guardians/turning-18-worker.ts --bundle --platform=node --format=esm --banner:js="import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);" --outfile=/out/turning-18-worker.mjs
RUN pnpm exec esbuild services/identity/src/events/migrate.ts --bundle --platform=node --format=esm --banner:js="import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);" --outfile=/out/migrate.mjs

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
ENV IDENTITY_MIGRATIONS_DIR=/app/migrations
COPY --from=build /out/server.mjs ./
COPY --from=build /out/publisher.mjs ./
COPY --from=build /out/turning-18-worker.mjs ./
COPY --from=build /out/migrate.mjs ./
COPY services/identity/migrations ./migrations
COPY ["docs v2/internal.proto", "docs v2/internal.proto"]
COPY ["docs v2/valkey-events.schema.json", "docs v2/valkey-events.schema.json"]
USER node
EXPOSE 8101 9101
CMD ["node", "server.mjs"]
