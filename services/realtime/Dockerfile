FROM node:24-bookworm-slim AS build
WORKDIR /src
COPY . .
RUN corepack enable && pnpm install --frozen-lockfile --filter circleup --filter @circleup/realtime
RUN pnpm exec esbuild services/realtime/src/server.ts --bundle --platform=node --format=esm --banner:js="import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);" --outfile=/out/server.mjs
RUN pnpm exec esbuild services/realtime/src/events/worker.ts --bundle --platform=node --format=esm --banner:js="import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);" --outfile=/out/consumer.mjs
RUN pnpm exec esbuild services/realtime/src/events/migrate.ts --bundle --platform=node --format=esm --banner:js="import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);" --outfile=/out/migrate.mjs
RUN pnpm exec esbuild services/realtime/src/group-feed-worker.ts --bundle --platform=node --format=esm --banner:js="import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);" --outfile=/out/group-feed.mjs

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
ENV REALTIME_MIGRATIONS_DIR=/app/migrations
COPY --from=build /out/server.mjs ./
COPY --from=build /out/consumer.mjs ./
COPY --from=build /out/migrate.mjs ./
COPY --from=build /out/group-feed.mjs ./
COPY services/realtime/migrations ./migrations
COPY ["docs v2/valkey-events.schema.json", "docs v2/valkey-events.schema.json"]
COPY ["docs v2/internal.proto", "docs v2/internal.proto"]
USER node
EXPOSE 8104
CMD ["node", "server.mjs"]
