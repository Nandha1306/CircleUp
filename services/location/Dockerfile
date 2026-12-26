FROM node:24-bookworm-slim AS build
WORKDIR /src
COPY . .
RUN corepack enable && pnpm install --frozen-lockfile --filter circleup --filter @circleup/location
RUN pnpm exec esbuild services/location/src/server.ts --bundle --platform=node --format=esm --banner:js="import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);" --outfile=/out/server.mjs
RUN pnpm exec esbuild packages/events/producer-worker.ts packages/events/domain-cli.ts --bundle --platform=node --format=esm --banner:js="import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);" --outdir=/out

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
ENV LOCATION_MIGRATIONS_DIR=/app/migrations
COPY --from=build /out/server.mjs ./
COPY --from=build /out/producer-worker.js ./publisher.mjs
COPY --from=build /out/domain-cli.js ./migrate.mjs
COPY services/location/migrations ./migrations
COPY ["docs v2/internal.proto", "docs v2/internal.proto"]
COPY ["docs v2/openapi.json", "docs v2/openapi.json"]
COPY ["docs v2/valkey-events.schema.json", "docs v2/valkey-events.schema.json"]
USER node
EXPOSE 8105 9105
CMD ["node", "server.mjs"]
