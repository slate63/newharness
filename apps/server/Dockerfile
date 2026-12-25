# syntax=docker/dockerfile:1
FROM ghcr.io/astral-sh/uv:0.14.0 AS uv

FROM node:26-bookworm-slim AS node
FROM node AS build
RUN npm install -g pnpm@12.30.1 >/dev/null
WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
COPY packages/documents/package.json packages/documents/
COPY packages/engine/package.json packages/engine/
COPY packages/holder/package.json packages/holder/
COPY packages/nethelper/package.json packages/nethelper/
COPY packages/protocol/package.json packages/protocol/
COPY packages/runtime/package.json packages/runtime/
COPY packages/sandbox/package.json packages/sandbox/
# The desktop app is no part of a server. Its folder is kept out by .dockerignore too.
RUN pnpm install --frozen-lockfile --filter "!@newharness/desktop" >/dev/null
COPY . .
RUN pnpm build && rm -rf node_modules apps/*/node_modules packages/*/node_modules \
  && pnpm install --frozen-lockfile --prod --filter "!@newharness/desktop" >/dev/null

# What the built-in shell runs with. Every download has its hash here or in wheels.json, and the build stops when one differs.
FROM scratch AS deno-amd64
ADD --checksum=sha256:8ce63c0f2940d01c56d01c24669876398f2308ace98791f0648e882e09cb2b63 https://github.com/denoland/deno/releases/download/v2.9.10/deno-x86_64-unknown-linux-gnu.zip /deno.zip
FROM scratch AS deno-arm64
ADD --checksum=sha256:1bd35139f9c0834e9b79d251584109cbe645954262f6378de313dae527d98e2c https://github.com/denoland/deno/releases/download/v2.9.10/deno-aarch64-unknown-linux-gnu.zip /deno.zip
FROM deno-$TARGETARCH AS deno

FROM node AS engine
RUN apt-get update && apt-get install -y --no-install-recommends bzip2 ca-certificates curl jq unzip
WORKDIR /src
COPY --from=deno /deno.zip ./
ADD --checksum=sha256:ff3e5f9d9bc8e98ff30b99515535fc24d375994f47a978c61975d653e162ca37 https://github.com/pyodide/pyodide/releases/download/314.0.8/pyodide-core-314.0.8.tar.bz2 pyodide.tar.bz2
RUN mkdir -p /made/bin /made/engine/wheels && unzip -q deno.zip -d /made/bin && tar -xjf pyodide.tar.bz2 --no-same-owner -C /made/engine
COPY packages/engine/wheels.json /made/engine/
RUN cd /made/engine/wheels && jq -r '.[].url' ../wheels.json > /src/urls && jq -r '.[] | .sha256 + "  " + (.url | split("/") | last)' ../wheels.json > /src/hashes \
  && xargs curl --fail --silent --show-error --location --proto =https --retry 3 --retry-all-errors --remote-name-all < /src/urls \
  && sha256sum --check --strict --quiet /src/hashes && chmod -R a+rX /made

# Small programs of our own; each says at its top what it is for.
FROM ubuntu:26.04 AS helpers
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev
COPY apps/server/*.c /src/
RUN mkdir /made && cd /src && gcc -shared -fPIC -O2 -Wall -Werror -o /made/open-folder.so open-folder.c \
  && gcc -shared -fPIC -O2 -Wall -Werror -o /made/keep-out.so keep-out.c && gcc -O2 -Wall -Werror -o /made/no-network no-network.c \
  && gcc -O2 -Wall -Werror -o /made/launch launch.c \
  && gcc -O2 -Wall -Wextra -Werror -o /made/engine-start engine-start.c

FROM ubuntu:26.04
RUN apt-get update && apt-get upgrade -y && apt-get install -y --no-install-recommends \
    bubblewrap ca-certificates curl fontconfig fonts-dejavu-core git less libnss-wrapper libssl3t64 libstdc++6 openssl \
    postgresql-18 \
    python3 python3-docx python3-matplotlib python3-numpy python3-openpyxl python3-pandas python3-pil python3-pip python3-lxml python3-reportlab python3-typing-extensions python3-venv python3-xlsxwriter \
    ripgrep socat tini unzip zip \
  && rm -rf /var/lib/apt/lists/*
# pypdf in the version that the built-in shell has: an older one puts each cell of a table on a line of its own.
RUN pip install --break-system-packages --no-deps --no-cache-dir python-pptx==1.0.2 pypdf==7.4.2
# The system's matplotlib wants its settings from /etc, which the command sandbox does not show. The same file is with its other data.
RUN file="$(python3 -c "import matplotlib; print(matplotlib.__file__)")" \
  && grep -q "yield '/etc/matplotlibrc'" "$file" && test -f /usr/share/matplotlib/mpl-data/matplotlibrc \
  && sed -i "s#yield '/etc/matplotlibrc'#yield '/usr/share/matplotlib/mpl-data/matplotlibrc'#" "$file" && python3 -m py_compile "$file" \
  && python3 -c "import matplotlib; assert matplotlib.matplotlib_fname().startswith('/usr/share/'), matplotlib.matplotlib_fname()"
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
COPY --from=uv /uv /uvx /usr/local/bin/
COPY --from=helpers /made/ /usr/local/lib/newharness/
# These run inside the command sandbox, which sees this folder and not /app.
COPY --chmod=755 packages/sandbox/programs/ /usr/local/lib/newharness/
COPY --from=engine /made/bin/deno /usr/local/bin/deno
COPY --from=engine /made/engine /usr/local/lib/newharness/engine
# Beside its runtime and outside /app, because Deno may read that one folder and no other.
COPY --from=build /app/packages/engine/dist/engine.js /usr/local/lib/newharness/engine/engine.js
COPY --from=build /app /app
# The licences of the programs copied in above; those of the system packages are under /usr/share/doc.
COPY --from=node /usr/local/LICENSE /usr/share/doc/node/LICENSE
COPY licences/ /usr/share/doc/newharness/
RUN useradd --uid 10001 --create-home --home-dir /home/server server \
  && mkdir -p /data /database /workspaces /run/newharness && chown server /data /database /workspaces /run/newharness \
  # So that a container run as another user, such as the owner of the folders on a NAS, can use new volumes too.
  && chmod 1777 /data /database /workspaces /run/newharness
# No USER: launch.c becomes the owner of the data before anything else starts.
WORKDIR /app
ENV NODE_ENV=production
VOLUME ["/data", "/database", "/workspaces"]
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=60s \
  CMD if [ "$NH_ROLE" = runner ]; then test -n "$(find /run/newharness/holder-ok -mmin -1 2>/dev/null)"; exit; fi; \
  [ "$(id -u)" != 0 ] || as="setpriv --reuid=65534 --regid=65534 --clear-groups --no-new-privs"; $as curl -fsSk http://127.0.0.1:${NH_PORT:-8080}/health || $as curl -fsSk https://127.0.0.1:${NH_PORT:-8080}/health
ENTRYPOINT ["/usr/local/lib/newharness/launch"]
