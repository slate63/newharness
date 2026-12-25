import { defineConfig } from "vitest/config";
const configuration = defineConfig({ test: { include: ["packages/holder/temporary-10-11/*.proof.ts"], root: ".", testTimeout: 120_000, fileParallelism: false, expect: { poll: { timeout: 10_000 } } } });
export default configuration;
