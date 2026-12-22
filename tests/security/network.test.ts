import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { confinedCommand } from "../../apps/server/src/confine.ts";
import { runSandboxed } from "../../packages/sandbox/src/index.ts";

/** Runs a script the way the entry point runs the core: no network of its own. */
const confined = (script: string) => {
  const [command = "", ...args] = confinedCommand(["/bin/bash", "-c", script]);
  return spawnSync(command, args, { encoding: "utf8", timeout: 30_000 });
};

describe("only the network helper can reach out", () => {
  it("the container itself has a way out, so the next checks mean something", () => {
    execFileSync("curl", ["-sm10", "-o", "/dev/null", "https://1.1.1.1"]);
  });
  it("a process confined like the core has none", () => {
    for (const target of ["https://1.1.1.1", "https://huggingface.co", "http://host.docker.internal:18080", "http://127.0.0.1:8080"]) {
      expect(confined(`curl -sm4 -o /dev/null ${target}`).status, target).not.toBe(0);
    }
    expect(confined("timeout 4 bash -c 'echo x > /dev/udp/1.1.1.1/53'").status).not.toBe(0);
  });
  it("the core can start sandboxed children from inside its own confinement", () => {
    const script = `cat > /tmp/child.ts <<'X'\nimport { checkSandbox } from "/app/packages/sandbox/src/index.ts";\nconsole.log(JSON.stringify(await checkSandbox()));\nX\nnode /tmp/child.ts`;
    const result = confined(script);
    expect(result.stdout, result.stderr).toContain('{"available":true}');
  });
  it("the sandbox is refused, not skipped, when it cannot start", async () => {
    const home = mkdtempSync("/data/x-");
    const result = await runSandboxed({ mounts: [{ host: "/does/not/exist", inside: "/workspace", writable: true }], protectedPaths: [], workingDirectory: "/workspace", home: "/workspace" }, ["echo", "ran"], { timeoutMs: 5000 });
    expect(result.output).not.toContain("ran\n");
    rmSync(home, { recursive: true });
  });
});
