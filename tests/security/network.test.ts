import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { confinedCommand, withoutNetwork } from "../../apps/server/src/confine.ts";
import { runSandboxed } from "../../packages/sandbox/src/index.ts";

/** Runs a script the way the entry point runs the core: no network of its own. */
const confined = (script: string, confine = confinedCommand) => {
  const [command = "", ...args] = confine(["/bin/bash", "-c", script]);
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
  it("nor has one behind the filter for hosts without namespaces, whatever it tries", () => {
    const filtered = (script: string) => confined(script, withoutNetwork);
    for (const target of ["https://1.1.1.1", "http://127.0.0.1:8080"]) expect(filtered(`curl -sm4 -o /dev/null ${target}`).status, target).not.toBe(0);
    const python = `import ctypes, socket
for family in (socket.AF_INET, socket.AF_INET6, socket.AF_NETLINK, socket.AF_PACKET):
    try: socket.socket(family, socket.SOCK_DGRAM); print("OPEN", family)
    except OSError: print("refused")
libc = ctypes.CDLL(None, use_errno=True)
for call in (425, 426, 427, 438): print("refused" if libc.syscall(call, 0, 0, 0, 0) == -1 and ctypes.get_errno() == 1 else "OPEN")
a, b = socket.socketpair(); a.send(b"private sockets work"); print(b.recv(99).decode())`;
    const result = filtered(`python3 - <<'X'\n${python}\nX`);
    expect(result.stdout.trim().split("\n"), result.stderr).toEqual([...Array<string>(8).fill("refused"), "private sockets work"]);
  });
  it("a process that can use the network cannot be reached into", () => {
    const script = `LD_PRELOAD=/usr/local/lib/newharness/keep-out.so sleep 20 & sleep 1; if (exec 3<>/proc/$!/mem) 2>/dev/null; then echo OPEN; else echo refused; fi; kill $!`;
    expect(confined(script, withoutNetwork).stdout.trim()).toBe("refused");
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
