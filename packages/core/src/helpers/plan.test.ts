import { describe, expect, it } from "vitest";
import { clash, readPlan } from "./plan.ts";

const task = (id: string, over: object = {}) => ({ id, helper: "builder" as const, task: `do ${id}`, ...over });
const problem = (...tasks: ReturnType<typeof task>[]) => readPlan({ tasks }).problem ?? "";

describe("reading a list of tasks", () => {
  it("takes a list, and one task in the short form", () => {
    expect(readPlan({ task: "x" }).tasks).toEqual([{ id: "task", helper: "builder", task: "x", needs: [], files: null, check: "" }]);
    expect(readPlan({ tasks: [task("a", { files: [] }), task("b", { needs: ["a", "a"], files: ["src/**"], check: " it runs " })] }).tasks).toMatchObject([{ files: null }, { needs: ["a"], files: ["src/**"], check: "it runs" }]);
    expect(readPlan({ tasks: Array.from({ length: 12 }, (_, i) => task(`t${i}`)) }).tasks).toHaveLength(12);
  });
  it("says what to put right, all of it at once, and that nothing was started", () => {
    expect(readPlan({}).problem).toMatch(/Nothing was started.*"tasks"/);
    expect(readPlan({ tasks: [] }).problem).toContain("Give a list of tasks");
    expect(problem(...Array.from({ length: 13 }, (_, i) => task(`t${i}`)))).toMatch(/13 tasks.*at most 12/);
    expect(problem(task("a"), task("a"))).toContain('"a" is used more than once');
    expect(problem(task("Fix It"))).toContain('"Fix It" cannot be an id');
    expect(problem(task("a", { task: " " }))).toContain('"a" has no text');
    const both = problem(task("a", { needs: ["z"] }), task("b", { needs: ["b"] }), task("c", { files: ["../secret"] }));
    expect(both).toContain('needs "z", which is not in the list. The ids are: a, b, c');
    expect(both).toContain('"b" needs itself');
    expect(both).toMatch(/Task "c".*cannot be used in files/);
  });
  it("finds a circle, however long, and names only what is in it", () => {
    const said = problem(task("start", { needs: ["a"] }), task("a", { needs: ["b"] }), task("b", { needs: ["c"] }), task("c", { needs: ["a"] }));
    expect(said).toContain("a needs b, b needs c, c needs a");
    expect(said).not.toContain("start needs");
    expect(readPlan({ tasks: [task("a"), task("b", { needs: ["a"] }), task("c", { needs: ["a"] }), task("d", { needs: ["b", "c"] })] }).tasks).toHaveLength(4);
  });
  it("knows which tasks may not run together", () => {
    const read = (over: object) => readPlan({ tasks: [task("x", over)] }).tasks?.[0] as never;
    expect(clash(read({ files: ["src/a.ts"] }), read({ files: ["src/b.ts"] }))).toBe(false);
    expect(clash(read({ files: ["src/a.ts"] }), read({ files: ["src/*.ts"] }))).toBe(true);
    expect(clash(read({ files: ["src"] }), read({ files: ["/workspace/src/deep/a.ts"] }))).toBe(true);
    expect(clash(read({}), read({ files: ["src/a.ts"] }))).toBe(true);
    expect(clash(read({ helper: "joiner" }), read({}))).toBe(true);
    expect(clash(read({ helper: "joiner", files: ["src/index.ts"] }), read({ files: ["src/a.ts"] }))).toBe(true);
    expect(clash(read({ files: ["src/a.ts"] }), read({ helper: "joiner", files: ["src/index.ts"] }))).toBe(true);
    expect(clash(read({ helper: "joiner", files: ["src/index.ts"] }), read({ helper: "scout" }))).toBe(false);
    expect(clash(read({ helper: "checker" }), read({}))).toBe(false);
  });
});
