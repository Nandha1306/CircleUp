FROM node:24-bookworm-slim
# Small test backend that exercises TLS and transport independently of features.
WORKDIR /app
COPY scripts/gateway/fixture.mjs ./
USER node
CMD ["node", "fixture.mjs"]
