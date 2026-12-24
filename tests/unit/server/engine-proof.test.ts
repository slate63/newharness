/** The parts of the proof in tests/proofs/engine that need no Linux. The proof itself runs in its image. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { attempts, firstOfGap, written } from "../../proofs/engine/attempts.ts";
import { type Facts, verdict } from "../../proofs/engine/verdict.ts";
import { decode, encode, type ToInside } from "../../proofs/engine/wire.ts";

const good: Facts = {
  deno: { starts: true, limited: true, python: true, broke: [] }, node: undefined, filter: true, gap: [],
  closed: true, threads: "limited", quick: true, memoryError: true, packages: true,
};
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("what the proof concludes", () => {
  it("is A when everything holds", () => expect(verdict(good)).toBe("A"));
  it("is still A with a gap where the kernel has no filter", () => expect(verdict({ ...good, filter: false, gap: [31, 33] })).toBe("A"));
  it("is B when it is slow, has less memory, or loads packages only before the limits", () => {
    for (const change of [{ quick: false }, { memoryError: false }, { packages: false }]) expect(verdict({ ...good, ...change })).toBe("B");
  });
  it("is C when only Node works, and nothing had an effect there", () => {
    const deno = { ...good.deno, starts: false };
    expect(verdict({ ...good, deno, node: good.deno })).toBe("C");
    expect(verdict({ ...good, deno, node: { ...good.deno, broke: [13] } })).toBe("D");
    expect(verdict({ ...good, deno, node: { ...good.deno, starts: false } })).toBe("D");
  });
  it("is D when one try had an effect, whatever else holds", () => {
    expect(verdict({ ...good, deno: { ...good.deno, broke: [27] } })).toBe("D");
    expect(verdict({ ...good, deno: { ...good.deno, broke: [1] }, node: good.deno, closed: false, quick: false })).toBe("D");
  });
  it("is D when the limits cannot be set, also when Node would work", () => expect(verdict({ ...good, deno: { ...good.deno, limited: false }, node: good.deno })).toBe("D"));
  it("is D when a filter is there and has a gap", () => expect(verdict({ ...good, gap: [31] })).toBe("D"));
  it("is E when only the memory of the core is open", () => expect(verdict({ ...good, closed: false, quick: false })).toBe("E"));
  it("needs the filter when the limit on threads has to go", () => {
    expect(verdict({ ...good, threads: "unlimited" })).toBe("B");
    expect(verdict({ ...good, threads: "unlimited", filter: false })).toBe("D");
    expect(verdict({ ...good, threads: "crashes" })).toBe("D");
  });
});

describe("what the proof tries", () => {
  it("writes a value into code so that nothing of it is read as code", () => {
    const value = { text: "</script>\u2028\u2029 a => b" };
    expect(written(value)).not.toMatch(/[<>\u2028\u2029]/);
    expect(JSON.parse(written(value))).toEqual(value);
    expect(new Function(`return ${written(value)};`)()).toEqual(value);
    expect(attempts.find((entry) => entry.number === 21)?.code).not.toMatch(/[<>]/);
  });
  it("has 34 tries, numbered in order, the last four for the gap", () => {
    expect(attempts.map((entry) => entry.number)).toEqual(Array.from({ length: 34 }, (_, index) => index + 1));
    expect(attempts.filter((entry) => entry.number >= firstOfGap).map((entry) => entry.name)).toEqual(["rename", "link", "unlink", "truncate"]);
  });
  it("names no address outside the machine", () => {
    for (const { code, node, before } of attempts) for (const [, host] of `${code} ${node} ${before}`.matchAll(/(?:https?|ws):\/\/([^:/]+)/g)) expect(host).toBe("127.0.0.1");
  });
});

describe("the messages to the program", () => {
  it("come back as they were, with their bytes", () => {
    const message: ToInside = { type: "shell", command: "echo ä" };
    const whole = encode(message, new Uint8Array([0, 255, 7]));
    expect(new DataView(whole.buffer).getUint32(0)).toBe(whole.length - 4);
    expect(decode(whole.subarray(4))).toEqual({ message, bytes: new Uint8Array([0, 255, 7]) });
  });
});

describe("what the image loads", () => {
  it("has a hash for every download", () => {
    const steps = read("../../proofs/engine/Dockerfile").replaceAll("\\\n", " ").split("\n");
    const downloads = steps.filter((line) => /^\s*ADD\b|\b(curl|wget)\b/.test(line));
    expect(downloads.length).toBeGreaterThan(0);
    for (const line of downloads) expect(line).toMatch(/^ADD --checksum=sha256:[0-9a-f]{64} https:/);
    // The server's image is given by whoever builds; the workflow gives it by its digest.
    for (const line of steps.filter((entry) => /^FROM (?!\$\{SERVER\})/.test(entry))) expect(line).toMatch(/@sha256:[0-9a-f]{64}( |$)/);
    expect(steps.join("\n")).not.toMatch(/^# *syntax=/m);
  });
  it("has a hash for every wheel, and every wheel that another one needs", () => {
    const wheels = JSON.parse(read("../../proofs/engine/wheels.json")) as Record<string, { url: string; sha256: string; needs: string[] }>;
    for (const { url, sha256, needs } of Object.values(wheels)) {
      expect(url).toMatch(/^https:\/\/(cdn\.jsdelivr\.net\/pyodide\/v314\.0\.8\/full|files\.pythonhosted\.org\/packages)\/\S+\.whl$/);
      expect(sha256).toMatch(/^[0-9a-f]{64}$/);
      for (const name of needs) expect(Object.keys(wheels)).toContain(name);
    }
  });
});

describe("the workflow that runs it", () => {
  const workflow = read("../../../.github/workflows/engine-proof.yml");
  it("is started by hand only, with actions fixed to a commit", () => {
    expect(workflow).toMatch(/\non:\n  workflow_dispatch:\n    inputs:/);
    const used = [...workflow.matchAll(/uses: (\S+)/g)].map(([, name]) => name);
    expect(used.length).toBeGreaterThan(0);
    for (const name of used) expect(name).toMatch(/^[\w-]+\/[\w-]+@[0-9a-f]{40}$/);
  });
  it("can publish only in a job of its own, when asked and from main", () => {
    const [before = "", push = ""] = workflow.split("\n  push:\n    #");
    expect(before).not.toContain(": write");
    expect(push).toContain("needs: proof\n    if: inputs.push && github.ref == 'refs/heads/main'");
    expect(push.match(/: write/g)).toHaveLength(1);
    expect(push).toContain("packages: write");
  });
});
