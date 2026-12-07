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
#
# Сборка в несколько этапов: в итоговый образ попадают только Node, зависимости
# для работы (без TypeScript, Jest и pnpm), собранный код и Mini App.

FROM node:24-bookworm-slim AS base
# openssl нужен движку миграций Prisma (prisma migrate deploy при запуске).
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# --- pnpm — только для этапов сборки ---
FROM base AS tools
RUN npm install -g pnpm@10.30.3 && npm cache clean --force
ENV CI=true

# --- Mini App ---
FROM tools AS webapp
WORKDIR /src/frontend
COPY lunch-splitter-frontend/package.json lunch-splitter-frontend/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY lunch-splitter-frontend/ ./
# VITE_API_URL пустой: backend сам раздаёт Mini App, /api — тот же адрес.
RUN VITE_API_URL= pnpm build

# --- Backend: сборка (все зависимости, включая TypeScript) ---
FROM tools AS build
WORKDIR /app
COPY lunch-splitter-backend/package.json lunch-splitter-backend/pnpm-lock.yaml lunch-splitter-backend/.pnpmfile.cjs ./
RUN pnpm install --frozen-lockfile
COPY lunch-splitter-backend/ ./
# prisma.config.ts требует DATABASE_URL даже для generate — при сборке хватит заглушки.
RUN DATABASE_URL=postgresql://build@localhost/build pnpm prisma:generate && pnpm build
# Сгенерированный клиент Prisma лежит в node_modules рядом с @prisma/client
# (…/node_modules/.prisma) — выносим его, чтобы переложить в набор без devDependencies.
RUN cp -rL "$(dirname "$(node -p "require.resolve('@prisma/client/package.json')")")/../../.prisma" /prisma-generated

# --- Backend: зависимости для работы ---
# Без devDependencies, то есть без TypeScript, Jest и Prisma CLI: CLI с его
# зависимостями — около 250 МБ, а миграции при запуске применяет dist/prisma/migrate.js.
FROM tools AS deps
WORKDIR /app
COPY lunch-splitter-backend/package.json lunch-splitter-backend/pnpm-lock.yaml lunch-splitter-backend/.pnpmfile.cjs ./
# Файлы копируются, а не связываются ссылками с хранилищем pnpm: хранилище в образ не идёт.
RUN pnpm install --frozen-lockfile --prod --config.package-import-method=copy
COPY --from=build /prisma-generated /prisma-generated
RUN cp -r /prisma-generated "$(dirname "$(node -p "require.resolve('@prisma/client/package.json')")")/../../.prisma"

# --- Итоговый образ ---
FROM base AS app
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY lunch-splitter-backend/package.json ./
COPY lunch-splitter-backend/prisma/migrations ./prisma/migrations
COPY --from=webapp /src/frontend/dist ./webapp
# Фото чеков: сюда compose монтирует том; папка должна принадлежать node.
RUN mkdir -p /app/data/receipts && chown -R node:node /app/data

ENV NODE_ENV=production \
    PORT=3000 \
    WEBAPP_DIST=/app/webapp
USER node
EXPOSE 3000
# Миграции при каждом запуске: уже применённые пропускаются.
CMD ["sh", "-c", "node dist/prisma/migrate.js && exec node --enable-source-maps dist/main.js"]
