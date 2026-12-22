import { describe, expect, it } from "vitest";
import { type HelperTask, readPlan } from "./plan.ts";
import { type Outcome, type Place, type Report, schedule } from "./schedule.ts";

const task = (id: string, over: Partial<HelperTask> = {}): HelperTask => ({ id, helper: "scout", task: id, needs: [], files: null, check: "", ...over });
const done = (text = "ok"): Outcome => ({ state: "done", text, turns: 1 });

/** Runs a plan by hand: a task goes on until the test ends it. */
function byHand(tasks: HelperTask[], atOnce = 1) {
  expect(readPlan({ tasks: tasks.map((entry) => ({ ...entry, files: entry.files ?? undefined })) }).problem).toBeUndefined();
  const open = new Map<string, { end: (outcome?: Outcome) => void; fail: (error: Error) => void; needed: Report[]; place: Place }>();
  const started: string[] = [];
  const states: string[] = [];
  const abort = new AbortController();
  const limit = { atOnce };
  let stopOne: (id: string) => Promise<void> | undefined = () => undefined;
  const result = schedule(tasks, {
    atOnce: () => limit.atOnce, signal: abort.signal, changed: (id, state) => states.push(`${id} ${state}`), stopper: (stop) => { stopOne = stop; },
    run: (entry, needed, place) => new Promise((resolve, reject) => {
      started.push(entry.id);
      const close = () => open.delete(entry.id);
      open.set(entry.id, { needed, place, end: (outcome = done(entry.id)) => { close(); resolve(outcome); }, fail: (error) => { close(); reject(error); } });
      place.signal.addEventListener("abort", () => { close(); resolve({ state: "stopped", text: "", turns: 0 }); });
    }),
  });
  result.catch(() => undefined);
  const now = () => [...open.keys()].join(" ");
  const end = async (id: string, outcome?: Outcome) => { open.get(id)?.end(outcome); await new Promise((r) => setTimeout(r)); };
  const settled = async () => (await result).map((report) => `${report.id} ${report.state}`).join(", ");
  return { open, started, states, abort, limit, result, now, end, settled, stopOne: (id: string) => stopOne(id) };
}
const files = (...list: string[]) => ({ helper: "builder" as const, files: list });

describe("the order of helpers", () => {
  it("starts each task the moment what it needs is done, without waiting for the rest of its row", async () => {
    const h = byHand([task("a"), task("b"), task("a2", { needs: ["a"] }), task("b2", { needs: ["b"] }), task("end", { needs: ["a2", "b2"] })], 4);
    expect(h.now()).toBe("a b");
    await h.end("a");
    expect(h.now()).toBe("b a2");
    await h.end("a2");
    expect(h.now()).toBe("b");
    await h.end("b");
    await h.end("b2");
    expect(h.open.get("end")?.needed.map((report) => report.text)).toEqual(["a2", "b2"]);
    await h.end("end");
    expect(await h.settled()).toBe("a done, b done, a2 done, b2 done, end done");
  });
  it.each([1, 2, 4])("never has more than %i at work, and gets through everything", async (atOnce) => {
    let most = 0;
    let now = 0;
    const tasks = Array.from({ length: 12 }, (_, i) => task(`t${i}`, i > 3 ? { needs: [`t${i - 4}`] } : {}));
    const reports = await schedule(tasks, { atOnce: () => atOnce, signal: new AbortController().signal, run: async () => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 1)); now--; return done(); } });
    expect(most).toBe(atOnce);
    expect(reports.map((report) => report.id)).toEqual(tasks.map((entry) => entry.id));
  });
  it("follows a limit that changes on the way, and never goes below one", async () => {
    const h = byHand([task("a"), task("b"), task("c"), task("d")], 0);
    expect(h.now()).toBe("a");
    h.limit.atOnce = 2;
    await h.end("a");
    expect(h.now()).toBe("b c");
    h.abort.abort();
  });
  it("keeps tasks apart whose files overlap, even when the list does not say so, and lets others pass", async () => {
    const h = byHand([task("page", files("src/page.ts")), task("all", files("src/**")), task("docs", files("docs/a.md")), task("look")], 4);
    expect(h.now()).toBe("page docs look");
    await h.end("page");
    expect(h.now()).toBe("docs look all");
    h.abort.abort();
  });
  it("runs a joiner, or a builder that names no files, with no other writer, but beside readers", async () => {
    const h = byHand([task("one", files("a.ts")), task("join", { helper: "joiner" }), task("any", { helper: "builder" }), task("two", files("b.ts")), task("look")], 4);
    expect(h.now()).toBe("one two look");
    await h.end("one");
    expect(h.now()).toBe("two look");
    await h.end("two");
    expect(h.now()).toBe("look join");
    await h.end("join");
    expect(h.now()).toBe("look any");
    h.abort.abort();
  });
});

describe("a joiner that names its files", () => {
  it.each([2, 4])("still works with no other writer, with %i at once", async (atOnce) => {
    const h = byHand([task("b", files("src/a.ts")), task("j", { helper: "joiner", files: ["src/index.ts"] }), task("look")], atOnce);
    expect(h.now()).toBe("b look");
    await h.end("b");
    expect(h.now()).toBe("look j");
    h.abort.abort();
  });
});

describe("a helper that fails", () => {
  it("stops only what needs it, directly or not, whatever the order of the list", async () => {
    const h = byHand([task("last", { needs: ["middle"] }), task("middle", { needs: ["bad", "good"] }), task("bad"), task("good"), task("after-good", { needs: ["good"] })], 2);
    await h.end("bad", { state: "failed", text: "no", turns: 1 });
    expect(h.states).toContain("last skipped");
    await h.end("good");
    await h.end("after-good");
    const reports = await h.result;
    expect(reports.map((report) => report.state)).toEqual(["skipped", "skipped", "failed", "done", "done"]);
    expect(reports[1]?.text).toBe("Not started, because it needs bad, which failed.");
    expect(reports[0]?.text).toBe("Not started, because it needs middle, which was skipped.");
  });
  it("ends the whole call when the server itself fails, once every helper has stopped", async () => {
    const h = byHand([task("a"), task("b"), task("c")], 2);
    h.open.get("a")?.fail(new Error("database gone"));
    await expect(h.result).rejects.toThrow("database gone");
    expect(h.now()).toBe("");
    expect(h.started).toEqual(["a", "b"]);
  });
});

describe("stopping", () => {
  it("stops what runs, starts nothing more and keeps what was done", async () => {
    const h = byHand([task("a"), task("b"), task("c"), task("d", { needs: ["a"] })], 2);
    await h.end("a");
    h.abort.abort();
    expect(await h.settled()).toBe("a done, b stopped, c stopped, d stopped");
    expect(h.started).toEqual(["a", "b", "c"]);
  });
  it("starts nothing when it was stopped before it began", async () => {
    const abort = new AbortController();
    abort.abort();
    const reports = await schedule([task("a")], { atOnce: () => 1, signal: abort.signal, run: async () => { throw new Error("started"); } });
    expect(reports[0]?.state).toBe("stopped");
  });
});

describe("a helper that waits for a person", () => {
  it("gives its place to another, keeps its files, and gets a place back before new work starts", async () => {
    const h = byHand([task("asks", files("a.ts")), task("same", files("a.ts")), task("b"), task("c")], 1);
    let answer = () => {};
    let back = false;
    void h.open.get("asks")?.place.away(() => new Promise<void>((resolve) => { answer = resolve; })).then(() => { back = true; });
    expect(h.now()).toBe("asks b");
    answer();
    await new Promise((r) => setTimeout(r));
    expect(back).toBe(false);
    await h.end("b");
    expect(back).toBe(true);
    expect(h.now()).toBe("asks");
    await h.end("asks");
    expect(h.now()).toBe("same");
    await h.end("same");
    await h.end("c");
    expect(await h.settled()).toBe("asks done, same done, b done, c done");
    expect(h.states.filter((state) => state.startsWith("asks"))).toEqual(["asks waiting", "asks running", "asks asking", "asks running", "asks done"]);
  });
  it("counts once when it asks two things together, or ends while asking", async () => {
    const h = byHand([task("asks"), task("b"), task("c"), task("d")], 1);
    const answers: (() => void)[] = [];
    for (let i = 0; i < 2; i++) void h.open.get("asks")?.place.away(() => new Promise<void>((resolve) => { answers.push(resolve); }));
    expect(h.now()).toBe("asks b");
    await h.end("asks");
    expect(h.now()).toBe("b");
    for (const answer of answers) answer();
    await h.end("b");
    expect(h.now()).toBe("c");
    await h.end("c");
    expect(h.now()).toBe("d");
    await h.end("d");
    expect(await h.settled()).toBe("asks done, b done, c done, d done");
  });
  it("can be stopped while everybody waits", async () => {
    const h = byHand([task("a"), task("b"), task("c")], 1);
    void h.open.get("a")?.place.away(() => new Promise(() => {}));
    void h.open.get("b")?.place.away(() => new Promise(() => {}));
    expect(h.now()).toBe("a b c");
    h.abort.abort();
    expect(await h.settled()).toBe("a stopped, b stopped, c stopped");
  });
});

describe("stopping one helper", () => {
  it.each([1, 2, 4])("skips what needs it and lets the others go on, %i at once", async (atOnce) => {
    const h = byHand([task("a"), task("b"), task("after-a", { needs: ["a"] }), task("last", { needs: ["after-a", "b"] }), task("after-b", { needs: ["b"] })], atOnce);
    await h.stopOne("a");
    expect(h.states).toContain("a stopped");
    expect(h.now()).toBe("b");
    await h.end("b");
    expect(h.now()).toBe("after-b");
    await h.end("after-b");
    expect(await h.settled()).toBe("a stopped, b done, after-a skipped, last skipped, after-b done");
    expect((await h.result)[2]?.text).toBe("Not started, because it needs a, which was stopped.");
  });
  it("works before it has started, and only while it has not ended", async () => {
    const h = byHand([task("a"), task("b"), task("c", { needs: ["b"] })], 1);
    await h.stopOne("b");
    expect(h.started).toEqual(["a"]);
    expect(h.stopOne("b")).toBeUndefined();
    expect(h.stopOne("nobody")).toBeUndefined();
    await h.end("a");
    expect(h.stopOne("a")).toBeUndefined();
    expect(await h.settled()).toBe("a done, b stopped, c skipped");
  });
  it("frees the files and the place it had", async () => {
    const h = byHand([task("a", files("x.ts")), task("b", files("x.ts")), task("c")], 1);
    await h.stopOne("a");
    expect(h.now()).toBe("b");
    await h.end("b");
    await h.end("c");
    expect(await h.settled()).toBe("a stopped, b done, c done");
  });
  it("does not wait for a place when it has its answer but others are at work", async () => {
    const h = byHand([task("asks"), task("b"), task("c")], 1);
    let answer = () => {};
    let back = false;
    void h.open.get("asks")?.place.away(() => new Promise<void>((resolve) => { answer = resolve; })).then(() => { back = true; });
    expect(h.now()).toBe("asks b");
    answer();
    await new Promise((r) => setTimeout(r));
    expect(back).toBe(false);
    await h.stopOne("asks");
    await new Promise((r) => setTimeout(r));
    expect(back).toBe(true);
    // Its place was given away long ago, so there is still only one.
    expect(h.now()).toBe("b");
    await h.end("b");
    expect(h.now()).toBe("c");
    await h.end("c");
    expect(await h.settled()).toBe("asks stopped, b done, c done");
    expect(h.states.filter((state) => state.startsWith("asks"))).toEqual(["asks waiting", "asks running", "asks asking", "asks stopped"]);
  });
});
