FROM node:24-bookworm-slim AS build
WORKDIR /src
COPY . .
RUN corepack enable && pnpm install --frozen-lockfile --filter circleup --filter @circleup/notifications
RUN pnpm exec esbuild services/notifications/src/server.ts --bundle --platform=node --format=esm --banner:js="import {createRequire as bundleRequire} from 'node:module'; const require=bundleRequire(import.meta.url);" --outfile=/out/server.mjs
# Check the complete ESM bundle, including the CommonJS compatibility banner.
RUN node --check /out/server.mjs

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /out/server.mjs ./
USER node
EXPOSE 8107
CMD ["node", "server.mjs"]
