import { closeSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { bubblewrapArguments, closeMounts, openMounts, openProtectedMounts, type SandboxPolicy } from "./bubblewrap.ts";
import { openInside } from "./open-inside.ts";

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

describe("a folder that must be no link", () => {
  const mounts = (folder: string): SandboxPolicy["mounts"] => [{ host: join(host, folder), inside: "/workspace", writable: false, noLink: true }, { host, inside: "/tmp", writable: true }];
  it("is mounted by what was opened, in its place among the others, and only for reading", () => {
    const given = policy({ mounts: mounts("own"), protectedPaths: ["/workspace/.git", "/tmp/own"] });
    const all = openMounts(given);
    const args = bubblewrapArguments(given, ["true"], all).join(" ");
    closeMounts(all);
    expect(all.map(({ path, writable }) => [path, writable])).toEqual([["/workspace", false], ["/tmp/own", false]]);
    expect(args).toContain(`--ro-bind-fd 4 /workspace --bind ${host} /tmp --ro-bind-fd 5 /tmp/own`);
    expect(args).not.toContain(join(host, "own"));
  });
  it("lets nothing start when it is one, or is missing, or was not opened", () => {
    for (const folder of ["link", "none"]) expect(() => openMounts(policy({ mounts: mounts(folder) })), folder).toThrow("The folder for /workspace is not there, or is a link.");
    expect(() => bubblewrapArguments(policy({ mounts: mounts("own") }), ["true"])).toThrow("was not opened");
  });
  it("is opened by nobody else either: nothing is reached through a root that is a link", () => {
    expect(openInside(join(host, "link"), join(host, "link", "b"))).toBeUndefined();
    expect(openInside(join(host, "link"), join(host, "link"))).toBeUndefined();
    const file = openInside(join(host, "other"), join(host, "other", "b"));
    expect(file).toBeDefined();
    closeSync(file as number);
  });
});
