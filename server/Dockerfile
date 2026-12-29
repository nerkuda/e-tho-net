# ETN server images (task K2, задача 3db76d75; ADRs ad67950b, aa9507e6, d17c3a29).
#
# Две цели из одного рантайма:
#   server — HTTP/REST/WS: ENTRYPOINT node server/dist/index.js
#   mcp    — MCP stdio:     ENTRYPOINT node server/dist/cli.js mcp
#
# Каталог данных — /data (ETN_DATA_DIR): классификация, инициализация, маркер
# mcp/ownership.json и ключ mcp/key делаются общим bootstrap-модулем рантайма,
# а не этим файлом (ADR aa9507e6 п. 5) — своей логики входа у образа нет.
#
# Метки собираются из build-args (их считает `server/scripts/lib/docker-metadata.mjs`:
# реестровое имя читается из `server/src/mcp/server.ts`, версия — из корневого
# `package.json`, лицензия — из `LICENSE`); литерала реестрового имени здесь нет
# намеренно. Обе цели падают, если метки не переданы: образ адресуется явно
# (`--target`), а не «собери что получится».
#
# Multi-arch (ошибка f93a019a, 0.18.1): образы собираются для linux/amd64 и
# linux/arm64 БЕЗ эмуляции QEMU. Установка зависимостей и сборка идут на
# BUILDPLATFORM (нативный amd64 раннера): `FROM --platform=$BUILDPLATFORM`, а
# целевая архитектура передаётся npm (`npm_config_arch` из `TARGETARCH`,
# `npm_config_libc=musl`) — prebuild-install better-sqlite3 скачивает готовый
# бинарник под целевую архитектуру (linuxmusl-arm64 / linuxmusl-x64). В
# стадиях целевой платформы (runtime, server, mcp) RUN-шагов нет — только
# COPY/ENV/LABEL/ENTRYPOINT, поэтому QEMU не задействуется вовсе. Проверка
# build-args тоже вынесена на BUILDPLATFORM (стадии validate-*): маркер
# копируется в целевой образ, чтобы стадия входила в граф сборки цели.
#
# `better-sqlite3` ставится из prebuilt-бинарников на node:22 — Python и
# toolchain не нужны. Клиент Electron в образ не входит.

# Prod-зависимости рантайма: ставятся на BUILDPLATFORM под целевую
# архитектуру (TARGETARCH=amd64|arm64) и переносятся в runtime через COPY.
FROM --platform=$BUILDPLATFORM node:22-alpine AS deps
ARG TARGETARCH
ENV npm_config_libc=musl
WORKDIR /app

# Манифесты workspace (клиент в образ не входит).
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY markdown/package.json markdown/
COPY server/package.json server/
# Prod-зависимости (только сервер — better-sqlite3 prebuilt под целевую
# архитектуру и musl; без эмуляции). Node/npm зовут архитектуру x64 там, где
# buildx даёт TARGETARCH=amd64 (arm64 совпадает): prebuild-install ищет
# asset linuxmusl-x64 / linuxmusl-arm64; с «amd64» он ушёл бы в node-gyp.
RUN case "$TARGETARCH" in \
      amd64) npm_arch=x64 ;; \
      arm64) npm_arch=arm64 ;; \
      *) echo "неизвестная TARGETARCH: $TARGETARCH (ожидается amd64 или arm64)" >&2; exit 1 ;; \
    esac && \
    export npm_config_arch="$npm_arch" && \
    npm install --omit=dev --workspace @etn/server --include-workspace-root && \
    npm install --omit=dev --workspace @etn/shared --include-workspace-root && \
    npm install --omit=dev --workspace @etn/markdown --include-workspace-root

FROM --platform=$BUILDPLATFORM node:22-alpine AS builder
WORKDIR /build

# Установка всех workspace (npm-hoisting в корень), клиент — только манифест.
# Сборка компилирует TypeScript и платформенных бинарников не исполняет,
# поэтому ставится нативно (без подмены архитектуры npm).
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY markdown/package.json markdown/
COPY server/package.json server/
COPY client/package.json client/
RUN npm install

# Компиляция shared + markdown + server: клиент в образе не нужен.
COPY tsconfig.base.json ./
COPY shared/ shared/
COPY markdown/ markdown/
COPY server/ server/
RUN npm run build:shared && npm -w @etn/server run build

# Проверка обязательных build-args — на BUILDPLATFORM, без RUN на целевой
# платформе. Маркер /validated копируется в цель: так стадия входит в граф
# сборки цели, и сборка без build-args падает.
FROM --platform=$BUILDPLATFORM node:22-alpine AS validate-server
ARG VERSION
ARG REVISION
ARG SOURCE_URL
ARG LICENSE
RUN test -n "$VERSION" && test -n "$REVISION" && test -n "$SOURCE_URL" && \
    test -n "$LICENSE" && touch /validated

FROM --platform=$BUILDPLATFORM node:22-alpine AS validate-mcp
ARG VERSION
ARG REVISION
ARG SOURCE_URL
ARG LICENSE
ARG MCP_REGISTRY_NAME
RUN test -n "$VERSION" && test -n "$REVISION" && test -n "$SOURCE_URL" && \
    test -n "$LICENSE" && test -n "$MCP_REGISTRY_NAME" && touch /validated

# Общий слой рантайма: prod-зависимости и собранный сервер.
# Стадия целевой платформы — без RUN (QEMU не задействуется).
FROM node:22-alpine AS runtime
ENV NODE_ENV=production \
    ETN_DATA_DIR=/data
WORKDIR /app

# Prod-зависимости (и манифесты) — из deps, собранный сервер — из builder.
COPY --from=deps /app ./
COPY --from=builder /build/shared/dist ./shared/dist
COPY --from=builder /build/markdown/dist ./markdown/dist
COPY --from=builder /build/server/dist ./server/dist
COPY --from=builder /build/server/migrations ./server/migrations

VOLUME /data

# HTTP-образ: GUI-сервер. Реестровой MCP-метки на нём нет — он не запускает MCP.
FROM runtime AS server
ARG VERSION
ARG REVISION
ARG SOURCE_URL
ARG LICENSE
# Проверка build-args — в validate-server (BUILDPLATFORM); маркер держит её в графе цели.
COPY --from=validate-server /validated /app/.validated
# В контейнере слушаем все интерфейсы и штатный порт ETN: без этого plain
# `docker run -p 4321:4321` не отвечает (сервер по умолчанию 127.0.0.1:3000).
ENV ETN_HOST=0.0.0.0 \
    ETN_PORT=4321
LABEL org.opencontainers.image.title="ETN server (HTTP)" \
      org.opencontainers.image.description="ETN knowledge-graph server: REST, WebSocket and the web UI backend" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}" \
      org.opencontainers.image.source="${SOURCE_URL}" \
      org.opencontainers.image.licenses="${LICENSE}"

EXPOSE 4321
ENTRYPOINT ["node", "server/dist/index.js"]

# stdio-образ MCP-сервера: тот же рантайм, другой вход. Единственный образ с
# меткой владения `io.modelcontextprotocol.server.name` (ADR d17c3a29 п. 2).
FROM runtime AS mcp
ARG VERSION
ARG REVISION
ARG SOURCE_URL
ARG LICENSE
ARG MCP_REGISTRY_NAME
# Проверка build-args (включая MCP_REGISTRY_NAME) — в validate-mcp (BUILDPLATFORM).
COPY --from=validate-mcp /validated /app/.validated
LABEL org.opencontainers.image.title="ETN MCP server (stdio)" \
      org.opencontainers.image.description="ETN MCP server: graph-of-thoughts knowledge bases over stdio" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}" \
      org.opencontainers.image.source="${SOURCE_URL}" \
      org.opencontainers.image.licenses="${LICENSE}" \
      io.modelcontextprotocol.server.name="${MCP_REGISTRY_NAME}"

ENTRYPOINT ["node", "server/dist/cli.js", "mcp"]
