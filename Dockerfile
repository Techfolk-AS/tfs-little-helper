FROM oven/bun:1.4.5-slim AS dependencies
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

FROM oven/bun:1.4.5-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=dependencies --chown=bun:bun /app/node_modules ./node_modules
COPY --chown=bun:bun package.json tsconfig.json ./
COPY --chown=bun:bun src ./src
COPY --chown=bun:bun docs/klubbhus-ventilation-messages.json ./docs/klubbhus-ventilation-messages.json
USER bun
CMD ["bun", "--no-env-file", "src/main.ts"]
