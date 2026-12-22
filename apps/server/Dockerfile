# syntax=docker/dockerfile:1
# The pinned llama.cpp build, 13559, for the small built-in models. This digest is the one place it is named.
ARG LLAMA_IMAGE=ghcr.io/ggml-org/llama.cpp:server@sha256:2819eb6e66a3748779389ee00ad9fa3b70671db6f066fa259931b732b5e72c10
FROM ${LLAMA_IMAGE} AS llama

FROM ghcr.io/astral-sh/uv:0.14.0 AS uv

FROM node:26-bookworm-slim AS node
FROM node AS build
RUN npm install -g pnpm@12.30.1 >/dev/null
WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
COPY packages/nethelper/package.json packages/nethelper/
COPY packages/protocol/package.json packages/protocol/
COPY packages/runtime/package.json packages/runtime/
COPY packages/sandbox/package.json packages/sandbox/
RUN pnpm install --frozen-lockfile >/dev/null
COPY . .
RUN pnpm build && rm -rf node_modules apps/*/node_modules packages/*/node_modules \
  && pnpm install --frozen-lockfile --prod >/dev/null

# Small programs of our own; each says at its top what it is for.
FROM ubuntu:26.04 AS helpers
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev
COPY apps/server/*.c /src/
RUN mkdir /made && cd /src && gcc -shared -fPIC -O2 -Wall -Werror -o /made/open-folder.so open-folder.c \
  && gcc -shared -fPIC -O2 -Wall -Werror -o /made/keep-out.so keep-out.c && gcc -O2 -Wall -Werror -o /made/no-network no-network.c \
  && gcc -O2 -Wall -Werror -o /made/launch launch.c

FROM ubuntu:26.04
RUN apt-get update && apt-get upgrade -y && apt-get install -y --no-install-recommends \
    bubblewrap ca-certificates curl fontconfig fonts-dejavu-core git libgomp1 libnss-wrapper libssl3t64 libstdc++6 \
    postgresql-18 \
    python3 python3-docx python3-openpyxl python3-pil python3-pip python3-lxml python3-pypdf python3-reportlab python3-typing-extensions python3-venv python3-xlsxwriter \
    ripgrep socat tini unzip zip \
  && rm -rf /var/lib/apt/lists/*
RUN pip install --break-system-packages --no-deps --no-cache-dir python-pptx==1.0.2
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
COPY --from=uv /uv /uvx /usr/local/bin/
COPY --from=llama /app /opt/llama
COPY --from=helpers /made/ /usr/local/lib/newharness/
COPY --from=build /app /app
# The licences of the programs copied in above; those of the system packages are under /usr/share/doc.
COPY --from=node /usr/local/LICENSE /usr/share/doc/node/LICENSE
COPY licences/ /usr/share/doc/newharness/
RUN useradd --uid 10001 --create-home --home-dir /home/server server \
  && mkdir -p /data /database /models /workspaces /run/newharness && chown server /data /database /models /workspaces /run/newharness \
  # So that a container run as another user, such as the owner of the folders on a NAS, can use new volumes too.
  && chmod 1777 /data /database /models /workspaces /run/newharness
# No USER: launch.c becomes the owner of the data before anything else starts.
WORKDIR /app
ENV NODE_ENV=production
VOLUME ["/data", "/database", "/models", "/workspaces"]
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=60s \
  CMD [ "$(id -u)" != 0 ] || as="setpriv --reuid=65534 --regid=65534 --clear-groups --no-new-privs"; $as curl -fsSk http://127.0.0.1:${NH_PORT:-8080}/health || $as curl -fsSk https://127.0.0.1:${NH_PORT:-8080}/health
ENTRYPOINT ["/usr/local/lib/newharness/launch"]
