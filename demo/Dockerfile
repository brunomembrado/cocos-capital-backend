FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN npm install -g pnpm@12.23.0
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY src src
COPY tsconfig.json .
RUN pnpm build && pnpm prune --prod

FROM node:24-trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends postgresql-17 redis-server tini && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY db ./db
COPY docs/openapi-v1.json docs/openapi-v2.json ./docs/
COPY demo ./demo
USER node
ENTRYPOINT ["/usr/bin/tini", "-g", "--"]
CMD ["bash", "demo/start.sh"]
