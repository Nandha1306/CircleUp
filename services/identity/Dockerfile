FROM node:24-bookworm-slim AS build
WORKDIR /src
COPY . .
# The bundle imports pg from Identity's workspace, so install that workspace as well as build tools.
RUN corepack enable && pnpm install --frozen-lockfile --filter circleup --filter @circleup/identity
RUN pnpm exec esbuild services/identity/src/server.ts --bundle --platform=node --format=esm --banner:js="import {createRequire} from 'node:module'; const require=createRequire(import.meta.url);" --outfile=/out/server.mjs

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /out/server.mjs ./
USER node
EXPOSE 8101
CMD ["node", "server.mjs"]
