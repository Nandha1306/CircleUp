FROM node:24-bookworm-slim AS build
WORKDIR /src
# Cache the service's root dependencies separately from source/study-note edits.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN corepack enable && pnpm install --frozen-lockfile --filter circleup
COPY . .
# Swagger also imports createRequire. Give the runtime bridge its own name so
# esbuild's emitted import cannot redeclare the banner's binding.
RUN pnpm exec esbuild services/media/src/server.ts --bundle --platform=node --format=esm --banner:js="import {createRequire as __circleupMediaCreateRequire} from 'node:module'; const require=__circleupMediaCreateRequire(import.meta.url);" --outfile=/out/server.mjs
# Validate the actual Docker artifact, not only the TypeScript source. A bundle
# with a duplicate import must fail CI's image build instead of crashing later.
RUN node --check /out/server.mjs

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
ENV MEDIA_INTERNAL_PROTO=/app/contracts/internal.proto
COPY --from=build /out/server.mjs ./
COPY --from=build ["/src/docs v2/internal.proto", "./contracts/internal.proto"]
USER node
EXPOSE 8106
CMD ["node", "server.mjs"]
