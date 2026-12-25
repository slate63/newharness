// TEMPORARY. A server that is ended itself.
import { spawnSandboxed } from "../../packages/sandbox/src/index.ts";
const home = process.argv[2] as string;
for (let i = 0; i < 5; i++) spawnSandboxed({ mounts: [{ host: home, inside: "/workspace", writable: true }], protectedPaths: [], workingDirectory: "/workspace", home: "/workspace" }, ["/bin/bash", "-c", "sleep 77 & sleep 77"]);
setTimeout(() => console.log("ready"), 1000);
