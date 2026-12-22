import { defineConfig } from "vitest/config";

const configuration = defineConfig({ test: { include: ["tests/security/**/*.test.ts"], testTimeout: 60_000, hookTimeout: 60_000, fileParallelism: false } });
export default configuration;
