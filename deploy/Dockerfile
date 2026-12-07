# syntax=docker/dockerfile:1
#
# Образ для сервера: backend + собранный Mini App в одном контейнере.
# Контекст сборки — папка, где рядом лежат оба репозитория:
#   lunch-splitter/
#     lunch-splitter-backend/   (этот репозиторий)
#     lunch-splitter-frontend/
# Собирается через deploy/docker-compose.prod.yml (context: ../..).
# Debian (glibc), а не alpine: у @napi-rs/canvas готовые сборки под glibc,
# и для x86_64, и для ARM (Oracle Ampere).

FROM node:24-bookworm-slim AS base
# openssl нужен движку миграций Prisma (prisma migrate deploy при запуске).
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm@10.30.3 && npm cache clean --force
ENV CI=true

# --- Mini App ---
FROM base AS webapp
WORKDIR /src/frontend
COPY lunch-splitter-frontend/package.json lunch-splitter-frontend/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY lunch-splitter-frontend/ ./
# VITE_API_URL пустой: backend сам раздаёт Mini App, /api — тот же адрес.
RUN VITE_API_URL= pnpm build

# --- Backend ---
FROM base AS app
WORKDIR /app
COPY lunch-splitter-backend/package.json lunch-splitter-backend/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY lunch-splitter-backend/ ./
# prisma.config.ts требует DATABASE_URL даже для generate — при сборке хватит заглушки.
RUN DATABASE_URL=postgresql://build@localhost/build pnpm prisma:generate && pnpm build
COPY --from=webapp /src/frontend/dist ./webapp
# Фото чеков: сюда compose монтирует том; папка должна принадлежать node.
RUN mkdir -p /app/data/receipts && chown -R node:node /app/data

ENV NODE_ENV=production \
    PORT=3000 \
    WEBAPP_DIST=/app/webapp
USER node
EXPOSE 3000
# Миграции при каждом запуске: уже применённые prisma пропускает.
CMD ["sh", "-c", "pnpm exec prisma migrate deploy && exec node --enable-source-maps dist/main.js"]
