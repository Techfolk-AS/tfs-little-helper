FROM node:26-bookworm-slim AS build
WORKDIR /app
RUN npm install --global pnpm@12.24.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.json ./
COPY src ./src
COPY docs/klubbhus-ventilation-messages.json ./docs/klubbhus-ventilation-messages.json
RUN pnpm build && pnpm prune --prod

FROM node:26-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/docs ./docs
COPY --from=build --chown=node:node /app/package.json ./package.json
USER node
CMD ["node", "dist/main.js"]
