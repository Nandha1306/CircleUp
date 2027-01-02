FROM node:24-bookworm-slim AS build
WORKDIR /src
COPY . .
RUN corepack enable && pnpm install --frozen-lockfile --filter circleup --filter @circleup/notifications
RUN pnpm exec esbuild services/notifications/src/server.ts --bundle --platform=node --format=esm --banner:js="import {createRequire as bundleRequire} from 'node:module'; const require=bundleRequire(import.meta.url);" --outfile=/out/server.mjs
RUN pnpm exec esbuild services/notifications/src/poll-inbox-worker.ts --bundle --platform=node --format=esm --banner:js="import {createRequire as bundleRequire} from 'node:module'; const require=bundleRequire(import.meta.url);" --outfile=/out/poll-inbox-worker.mjs
RUN pnpm exec esbuild services/notifications/src/payment-reminder-worker.ts --bundle --platform=node --format=esm --banner:js="import {createRequire as bundleRequire} from 'node:module'; const require=bundleRequire(import.meta.url);" --outfile=/out/payment-reminder-worker.mjs
RUN pnpm exec esbuild services/notifications/src/browser-push-worker.ts --bundle --platform=node --format=esm --banner:js="import {createRequire as bundleRequire} from 'node:module'; const require=bundleRequire(import.meta.url);" --outfile=/out/browser-push-worker.mjs
RUN pnpm exec esbuild services/notifications/src/phone-push-worker.ts --bundle --platform=node --format=esm --banner:js="import {createRequire as bundleRequire} from 'node:module'; const require=bundleRequire(import.meta.url);" --outfile=/out/phone-push-worker.mjs
RUN pnpm exec esbuild services/notifications/src/call-push-worker.ts --bundle --platform=node --format=esm --banner:js="import {createRequire as bundleRequire} from 'node:module'; const require=bundleRequire(import.meta.url);" --outfile=/out/call-push-worker.mjs
RUN node --check /out/call-push-worker.mjs
RUN pnpm exec esbuild services/notifications/src/activity-worker.ts --bundle --platform=node --format=esm --banner:js="import {createRequire as bundleRequire} from 'node:module'; const require=bundleRequire(import.meta.url);" --outfile=/out/activity-worker.mjs
RUN pnpm exec esbuild services/notifications/src/announcement-worker.ts --bundle --platform=node --format=esm --banner:js="import {createRequire as bundleRequire} from 'node:module'; const require=bundleRequire(import.meta.url);" --outfile=/out/announcement-worker.mjs
RUN node --check /out/announcement-worker.mjs
RUN pnpm exec esbuild services/notifications/src/arrival-worker.ts --bundle --platform=node --format=esm --banner:js="import {createRequire as bundleRequire} from 'node:module'; const require=bundleRequire(import.meta.url);" --outfile=/out/arrival-worker.mjs
RUN node --check /out/arrival-worker.mjs
RUN pnpm exec esbuild packages/events/service-migrate-cli.ts --bundle --platform=node --format=esm --banner:js="import {createRequire as bundleRequire} from 'node:module'; const require=bundleRequire(import.meta.url);" --outfile=/out/migrate.mjs
RUN node --check /out/migrate.mjs
RUN pnpm exec esbuild services/notifications/src/adult-notice-worker.ts --bundle --platform=node --format=esm --banner:js="import {createRequire as bundleRequire} from 'node:module'; const require=bundleRequire(import.meta.url);" --outfile=/out/adult-notice-worker.mjs
RUN pnpm exec esbuild services/notifications/src/invite-email-worker.ts --bundle --platform=node --format=esm --banner:js="import {createRequire as bundleRequire} from 'node:module'; const require=bundleRequire(import.meta.url);" --outfile=/out/invite-email-worker.mjs
RUN node --check /out/server.mjs && node --check /out/poll-inbox-worker.mjs && node --check /out/payment-reminder-worker.mjs && node --check /out/browser-push-worker.mjs && node --check /out/phone-push-worker.mjs && node --check /out/activity-worker.mjs && node --check /out/invite-email-worker.mjs && node --check /out/adult-notice-worker.mjs

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /out/server.mjs /out/poll-inbox-worker.mjs /out/payment-reminder-worker.mjs /out/browser-push-worker.mjs /out/phone-push-worker.mjs /out/call-push-worker.mjs /out/activity-worker.mjs /out/invite-email-worker.mjs /out/adult-notice-worker.mjs /out/announcement-worker.mjs /out/arrival-worker.mjs /out/migrate.mjs ./
COPY --from=build ["/src/docs v2/internal.proto", "/src/docs v2/valkey-events.schema.json", "./docs v2/"]
COPY --from=build /src/services/notifications/migrations ./services/notifications/migrations
USER node
EXPOSE 8107
CMD ["node", "server.mjs"]
