FROM node:24-bookworm-slim AS build
WORKDIR /app
RUN npm install -g pnpm@12.23.0
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY src src
COPY tsconfig.json .
RUN pnpm build && pnpm prune --prod
FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/dist dist
COPY db db
USER node
CMD ["node","dist/main.js"]
