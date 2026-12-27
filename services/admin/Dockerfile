FROM node:24-bookworm-slim AS build
WORKDIR /src
COPY . .
RUN corepack enable && pnpm install --frozen-lockfile --filter circleup --filter @circleup/admin
RUN pnpm exec esbuild services/admin/src/server.ts --bundle --platform=node --format=esm --banner:js="import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);" --outfile=/out/server.mjs

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --chown=node:node --from=build /out/server.mjs ./
COPY --chown=node:node services/admin/migrations ./migrations
COPY --chown=node:node ["docs v2/internal.proto", "docs v2/internal.proto"]
USER node
EXPOSE 8111
CMD ["node", "server.mjs"]
