# Integration-only composition: synthetic Identity/Groups decisions are never
# copied into the normal Media image. All storage, queue and TLS transports are real.
FROM node:24-bookworm-slim AS build
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN corepack enable && pnpm install --frozen-lockfile --filter circleup
COPY . .
RUN pnpm exec esbuild services/media/testing/server.ts --bundle --platform=node --format=esm --banner:js="import {createRequire as __circleupTestRequire} from 'node:module'; const require=__circleupTestRequire(import.meta.url);" --outfile=/out/server.mjs
RUN node --check /out/server.mjs
FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=build /out/server.mjs ./
COPY --from=build ["/src/docs v2/internal.proto", "./contracts/internal.proto"]
ENV NODE_ENV=test
USER node
CMD ["node", "server.mjs"]
