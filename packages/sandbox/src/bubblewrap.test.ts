import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { bubblewrapArguments, closeMounts, openProtectedMounts, type SandboxPolicy } from "./bubblewrap.ts";

let host: string;
beforeEach(() => {
  host = realpathSync(mkdtempSync(join(tmpdir(), "nh-bw-")));
  for (const path of ["own/.git/hooks", "other", ".git/hooks"]) mkdirSync(join(host, path), { recursive: true });
  for (const path of ["own/a", "other/b", "file"]) writeFileSync(join(host, path), "x");
  symlinkSync("other", join(host, "link"));
});
const policy = (over: Partial<SandboxPolicy>): SandboxPolicy => ({ mounts: [{ host, inside: "/workspace", writable: false }], protectedPaths: [], workingDirectory: "/workspace", home: "/tmp", ...over });
const opened = (over: Partial<SandboxPolicy>) => { const mounts = openProtectedMounts(policy(over)); closeMounts(mounts); return mounts.map(({ path, writable }) => `${writable ? "rw" : "ro"} ${path}`); };

describe("writable paths in a read-only mount", () => {
  it("are mounted over it, one by one", () => {
    expect(opened({ writablePaths: ["/workspace/own", "/workspace/file"] })).toEqual(["rw /workspace/own", "rw /workspace/file"]);
    const mounts = openProtectedMounts(policy({ writablePaths: ["/workspace/file"] }));
    const args = bubblewrapArguments(policy({}), ["true"], mounts).join(" ");
    closeMounts(mounts);
    expect(args).toMatch(new RegExp(`--ro-bind ${host} /workspace --bind-fd 4 /workspace/file`));
  });
  it("leave out links, what is missing, what is outside and the whole mount", () => {
    expect(opened({ writablePaths: ["/workspace/link", "/workspace/link/b", "/workspace/none", "/workspace/../etc", "/etc", "/workspace"] })).toEqual([]);
  });
  it("never win over a protected path", () => {
    const protectedPaths = ["/workspace/.git/hooks", "/workspace/own/.git/hooks"];
    expect(opened({ protectedPaths, writablePaths: ["/workspace/.git/hooks", "/workspace/own/../.git/hooks", "/workspace/own"] }))
      .toEqual(["rw /workspace/own", "rw /workspace/own/.git", "ro /workspace/own/.git/hooks"]);
  });
});
