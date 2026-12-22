# The server image plus the test runner. Never published.
FROM node:26-bookworm-slim AS dev
RUN npm install -g pnpm@12.30.1 >/dev/null
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile >/dev/null

FROM newharness-server
USER root
RUN rm -rf /app
COPY --from=dev --chown=server /app /app
USER server
ENTRYPOINT ["node", "node_modules/vitest/vitest.mjs", "run", "-c", "tests/security/vitest.config.ts"]
