import { closeSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { bubblewrapArguments, closeMounts, openMounts, openProtectedMounts, type SandboxPolicy, secretArguments } from "./bubblewrap.ts";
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

describe("secrets", () => {
  it("are in no argument, and reach bubblewrap by a descriptor of their own", () => {
    const mounts = openProtectedMounts(policy({ writablePaths: ["/workspace/file"] }));
    const given = policy({ environment: { A: "seen" }, secrets: { KEY: "zanzibar" } });
    const args = bubblewrapArguments(given, ["true"], mounts);
    closeMounts(mounts);
    expect(args.join(" ")).not.toContain("zanzibar");
    expect(args.join(" ")).toMatch(/--clearenv .*--args 5 .*-- true$/);
    expect(secretArguments(given)?.toString()).toBe("--setenv\0KEY\0zanzibar\0");
    expect(bubblewrapArguments(policy({}), ["true"])).not.toContain("--args");
  });
  it("cannot bring an argument of their own, nor another way out", () => {
    expect(() => secretArguments(policy({ secrets: { KEY: "a\0--bind\0/\0/" } }))).toThrow(/zero character/);
    expect(secretArguments(policy({ secrets: { HTTPS_PROXY: "http://elsewhere" }, egressSocket: "/run/x/egress.sock" }))).toBeUndefined();
  });
});

describe("a door", () => {
  const given = { egressSocket: "/run/x/egress.sock" };
  const door = { socket: "/run/x/door.sock", listen: [5173, 8000] };
  it("is not there unless the policy names one, and then nothing of it is", () => {
    for (const each of [policy({}), policy(given)]) expect(bubblewrapArguments(each, ["true"]).join(" ")).not.toMatch(/door|\/etc\/hosts|no_proxy/i);
    expect(bubblewrapArguments(policy({}), ["true"]).slice(-4)).toEqual(["--remount-ro", "/", "--", "true"]);
  });
  it("adds its socket, a list of hosts and its program, and takes nothing away", () => {
    for (const each of [{}, given]) {
      const [without, withDoor] = [bubblewrapArguments(policy(each), ["true"]), bubblewrapArguments(policy({ ...each, door }), ["true"])];
      const options = without.slice(0, without.indexOf("--chdir"));
      const added = withDoor.slice(0, withDoor.indexOf("--chdir"));
      let at = 0;
      for (const option of added) if (option === options[at]) at++;
      expect(at).toBe(options.length);
      expect(added.length - options.length).toBe(12);
      expect(added.join(" ")).toContain("--ro-bind /run/x/door.sock /run/door.sock --ro-bind /usr/local/lib/newharness/hosts /etc/hosts");
      expect(withDoor.at(-3)).toMatch(/door\.py \/run\/door\.sock 5173 8000 <\/dev\/null >\/dev\/null 2>&1; exec "\$@"$/);
    }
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
