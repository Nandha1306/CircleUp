FROM node:24-bookworm-slim AS build
WORKDIR /src
# Cache the service's root dependencies separately from source/study-note edits.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN corepack enable && pnpm install --frozen-lockfile --filter circleup
COPY . .
# Swagger also imports createRequire. Give the runtime bridge its own name so
# esbuild's emitted import cannot redeclare the banner's binding.
RUN pnpm exec esbuild services/media/src/server.ts --bundle --platform=node --format=esm --banner:js="import {createRequire as __circleupMediaCreateRequire} from 'node:module'; const require=__circleupMediaCreateRequire(import.meta.url);" --outfile=/out/server.mjs
# Sharp loads platform-specific native binaries at runtime, so keep it external.
RUN pnpm exec esbuild services/media/src/worker.ts --bundle --platform=node --format=esm --external:sharp --banner:js="import {createRequire as __circleupWorkerRequire} from 'node:module'; const require=__circleupWorkerRequire(import.meta.url);" --outfile=/out/worker.mjs
RUN node --check /out/worker.mjs
# Validate the actual Docker artifact, not only the TypeScript source. A bundle
# with a duplicate import must fail CI's image build instead of crashing later.
RUN node --check /out/server.mjs
RUN pnpm exec esbuild services/media/src/migrate.ts --bundle --platform=node --format=esm --banner:js="import {createRequire as bundleRequire} from 'node:module'; const require=bundleRequire(import.meta.url);" --outfile=/out/migrate.mjs
RUN node --check /out/migrate.mjs
RUN pnpm exec esbuild scripts/media-s3-staging-probe.ts --bundle --platform=node --format=esm --banner:js="import {createRequire as __circleupS3ProbeCreateRequire} from 'node:module'; const require=__circleupS3ProbeCreateRequire(import.meta.url);" --outfile=/out/s3-probe.mjs
RUN node --check /out/s3-probe.mjs

# Install only locked production dependencies for the native Sharp runtime.
FROM node:24-bookworm-slim AS runtime-deps
WORKDIR /deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN corepack enable && pnpm install --frozen-lockfile --prod --filter circleup

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
ENV MEDIA_INTERNAL_PROTO=/app/contracts/internal.proto
COPY --from=build /out/server.mjs /out/worker.mjs /out/s3-probe.mjs /out/migrate.mjs ./
ENV MEDIA_MIGRATIONS_DIR=/app/migrations
COPY services/media/migrations ./migrations
# Includes Sharp and its platform-specific optional packages from the Linux build.
COPY --from=runtime-deps /deps/node_modules ./node_modules
COPY --from=build ["/src/docs v2/internal.proto", "./contracts/internal.proto"]
# Shared member-auth and Swagger code read these by their repository path.
COPY --from=build ["/src/docs v2/internal.proto", "/src/docs v2/openapi.json", "./docs v2/"]
USER node
EXPOSE 8106
CMD ["node", "server.mjs"]
