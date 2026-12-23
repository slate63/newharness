import { describe, expect, it } from "vitest";
import { type HelperTask, readPlan } from "./plan.ts";
import { type Outcome, type Place, type Report, schedule } from "./schedule.ts";

const task = (id: string, over: Partial<HelperTask> = {}): HelperTask => ({ id, helper: "scout", task: id, needs: [], files: null, check: "", ...over });
const done = (text = "ok"): Outcome => ({ state: "done", text, turns: 1 });

/** Runs a plan by hand: a task goes on until the test ends it. */
function byHand(tasks: HelperTask[], atOnce = 1, place?: (task: HelperTask) => { key: string; most: number }) {
  expect(readPlan({ tasks: tasks.map((entry) => ({ ...entry, files: entry.files ?? undefined })) }).problem).toBeUndefined();
  const open = new Map<string, { end: (outcome?: Outcome) => void; fail: (error: Error) => void; needed: Report[]; place: Place }>();
  const started: string[] = [];
  const states: string[] = [];
  const abort = new AbortController();
  const limit = { atOnce };
  let stopOne: (id: string) => Promise<void> | undefined = () => undefined;
  const result = schedule(tasks, {
    atOnce: () => limit.atOnce, signal: abort.signal, changed: (id, state) => states.push(`${id} ${state}`), stopper: (stop) => { stopOne = stop; }, ...(place ? { place } : {}),
    run: (entry, needed, place) => new Promise((resolve, reject) => {
      started.push(entry.id);
      const close = () => open.delete(entry.id);
      open.set(entry.id, { needed, place, end: (outcome = done(entry.id)) => { close(); resolve(outcome); }, fail: (error) => { close(); reject(error); } });
      place.signal.addEventListener("abort", () => { close(); resolve({ state: "stopped", text: "", turns: 0 }); });
    }),
  });
  result.catch(() => undefined);
  const now = () => [...open.keys()].join(" ");
  const end = async (id: string, outcome?: Outcome) => { open.get(id)?.end(outcome); await new Promise((r) => setImmediate(r)); };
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

/** The host is the first letter of a task's name. */
const onHosts = (most: Record<string, number>) => ({ id }: HelperTask) => ({ key: id.charAt(0), most: most[id.charAt(0)] ?? 1 });
const tick = () => new Promise((resolve) => setImmediate(resolve));
/** Lets a helper ask the person, and gives the way to answer. */
function ask(place: Place | undefined) {
  const asked = { answer: () => {}, back: false };
  void place?.away(() => new Promise<void>((resolve) => { asked.answer = resolve; })).then(() => { asked.back = true; });
  return asked;
}

describe("helpers on several hosts", () => {
  it("work beside each other, and a second one for the same host waits, also when the work's own connection takes one", async () => {
    const h = byHand([task("a1"), task("a2"), task("b1")], 1, onHosts({ a: 1, b: 1 }));
    expect(h.now()).toBe("a1 b1");
    await h.end("b1");
    expect(h.now()).toBe("a1");
    await h.end("a1");
    expect(h.now()).toBe("a2");
    await h.end("a2");
    expect(await h.settled()).toBe("a1 done, a2 done, b1 done");
  });
  it("are four in all, or as many as the work's own connection takes when that is more", async () => {
    const five = ["a", "b", "c", "d", "e"].map((id) => task(id));
    const h = byHand(five, 1, onHosts({}));
    expect(h.now()).toBe("a b c d");
    await h.end("c");
    expect(h.now()).toBe("a b d e");
    h.abort.abort();
    const more = byHand(five, 5, onHosts({}));
    expect(more.now()).toBe("a b c d e");
    more.abort.abort();
  });
  it("are six on one host that takes six", () => {
    const h = byHand(Array.from({ length: 8 }, (_, index) => task(`a${index}`)), 6, onHosts({ a: 6 }));
    expect(h.now()).toBe("a0 a1 a2 a3 a4 a5");
    h.abort.abort();
  });
  it("give back only the place of their own host while they ask, and wait only for that one", async () => {
    const h = byHand([task("a1"), task("b1"), task("a2"), task("b2"), task("b3")], 1, onHosts({ a: 1, b: 1 }));
    const asked = ask(h.open.get("a1")?.place);
    expect(h.now()).toBe("a1 b1 a2");
    asked.answer();
    await tick();
    await h.end("b1");
    // The free place is on the other host, so new work gets it and the one that asked goes on waiting.
    expect(asked.back).toBe(false);
    expect(h.now()).toBe("a1 a2 b2");
    await h.end("a2");
    expect(asked.back).toBe(true);
    h.abort.abort();
  });
  it("do not hold back one that has its answer behind one whose host is busy", async () => {
    const h = byHand([task("a1"), task("b1"), task("a2"), task("b2")], 1, onHosts({ a: 1, b: 1 }));
    const [first, second] = [ask(h.open.get("a1")?.place), ask(h.open.get("b1")?.place)];
    expect(h.now()).toBe("a1 b1 a2 b2");
    first.answer();
    await tick();
    second.answer();
    await tick();
    await h.end("b2");
    expect([first.back, second.back]).toEqual([false, true]);
    await h.end("a2");
    expect(first.back).toBe(true);
    h.abort.abort();
  });
  it("go by the smallest number while several connections lead to one host", async () => {
    const h = byHand([task("one"), task("three"), task("other")], 1, ({ id }) => ({ key: "same", most: id === "one" ? 1 : 3 }));
    expect(h.now()).toBe("one");
    await h.end("one");
    expect(h.now()).toBe("three other");
    h.abort.abort();
  });
  it("let one that has its answer go before new work of its host, whose connection takes more", async () => {
    const h = byHand([task("one"), task("two", { needs: ["go"] }), task("three", { needs: ["go"] }), task("other"), task("go")], 1, ({ id }) => ({ key: id === "go" ? "go" : "same", most: id === "one" ? 1 : 2 }));
    expect(h.now()).toBe("one go");
    const asked = ask(h.open.get("one")?.place);
    expect(h.now()).toBe("one go other");
    asked.answer();
    await tick();
    await h.end("go");
    expect(h.now()).toBe("one other");
    await h.end("other");
    expect(asked.back).toBe(true);
    expect(h.now()).toBe("one");
    h.abort.abort();
  });
  it("still work, one by one, when their places cannot be read", async () => {
    const h = byHand([task("a"), task("b")], 4, () => { throw new Error("The connection is gone."); });
    expect(h.now()).toBe("a");
    await h.end("a");
    await h.end("b");
    expect(await h.settled()).toBe("a done, b done");
  });
  it("free the host they were on when its address changes meanwhile", async () => {
    let moved = false;
    const h = byHand([task("a"), task("b")], 1, ({ id }) => ({ key: moved && id === "a" ? "new" : "old", most: 1 }));
    moved = true;
    await h.end("a");
    expect(h.now()).toBe("b");
    h.abort.abort();
  });
});

describe("a place", () => {
  it("is not given to a helper that asks again while it waits for one", async () => {
    const h = byHand([task("asks"), task("b"), task("c")], 1);
    const place = h.open.get("asks")?.place;
    const first = ask(place);
    first.answer();
    await tick();
    const second = ask(place);
    await tick();
    await h.end("b");
    // The person may take hours over the second question.
    expect(h.now()).toBe("asks c");
    second.answer();
    await tick();
    expect(second.back).toBe(false);
    await h.end("c");
    expect(second.back).toBe(true);
    await h.end("asks");
    expect(await h.settled()).toBe("asks done, b done, c done");
  });
  it("is given back once, also when a helper asks after it has ended", async () => {
    const h = byHand([task("a"), task("b"), task("c")], 1);
    const place = h.open.get("a")?.place;
    await h.end("a");
    const late = ask(place);
    expect(h.now()).toBe("b");
    late.answer();
    await tick();
    expect(h.now()).toBe("b");
    h.abort.abort();
  });
});

/** The same numbers for the same seed, so that an order that fails can be run again. */
function numbers(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
  };
}

describe("whatever the order of ending, failing, stopping and asking", () => {
  it.each([["on several hosts", true], ["without hosts", false]])("no host has more at work than it takes, and no place is lost, %s", async (_name, hosts) => {
    for (let seed = 1; seed <= 300; seed++) {
      const pick = numbers(seed);
      const most: Record<string, number> = { a: 1 + pick(2), b: 1 + pick(3), c: 1 };
      const own = 1 + pick(5);
      const tasks = Array.from({ length: 12 }, (_, index) => task(`${"abc".charAt(pick(3))}${index}`));
      for (const [index, entry] of tasks.entries()) if (index && pick(4) === 0) entry.needs = [tasks[pick(index)]?.id as string];
      const h = byHand(tasks, own, hosts ? onHosts(most) : undefined);
      /** Questions that are open, and answered helpers that wait for their place. */
      const asking = new Map<string, { answer: () => void; back: boolean }[]>();
      const inAll = hosts ? Math.max(4, own) : own;
      const check = () => {
        // One that waits for the person, or for its place, does not work.
        const atWork = [...h.open.keys()].filter((id) => !(asking.get(id) ?? []).some((entry) => !entry.back));
        const context = `seed ${seed}: ${atWork.join(" ")}`;
        expect(atWork.length, context).toBeLessThanOrEqual(inAll);
        if (hosts) for (const [host, number] of Object.entries(most)) expect(atWork.filter((id) => id.startsWith(host)).length, context).toBeLessThanOrEqual(number);
        // Whatever could work does: a task that is ready waits only for a place that is really in use.
        for (const entry of tasks) {
          if (h.started.includes(entry.id) || h.states.some((state) => state === `${entry.id} stopped` || state === `${entry.id} skipped`)) continue;
          if (!entry.needs.every((id) => h.states.includes(`${id} done`))) continue;
          const full = atWork.length >= inAll || (hosts && atWork.filter((id) => id.startsWith(entry.id.charAt(0))).length >= (most[entry.id.charAt(0)] ?? 1));
          expect(full, `${context}; ${entry.id} waits for nothing`).toBe(true);
        }
      };
      check();
      for (let step = 0; step < 60 && h.open.size; step++) {
        const open = [...h.open.keys()];
        const id = open[pick(open.length)] as string;
        const questions = asking.get(id) ?? [];
        const what = pick(10);
        if (what < 4) {
          asking.set(id, [...questions, ask(h.open.get(id)?.place)]);
        } else if (what < 7) {
          for (const entry of pick(2) ? questions : questions.slice(0, 1)) entry.answer();
        } else if (what === 7) await h.end(id, { state: "failed", text: "no", turns: 1 });
        else if (what === 8) await h.stopOne((tasks[pick(tasks.length)] as HelperTask).id);
        else await h.end(id);
        await tick();
        // Of several questions only the last answer waits for the place; the ones before it say nothing about it.
        for (const list of asking.values()) if (list.length && list.every((entry) => entry.back)) list.length = 0;
        check();
      }
      // From here on nobody asks any more: everything must come to its end by itself.
      for (const list of asking.values()) for (const entry of list) entry.answer();
      if (pick(5) === 0) h.abort.abort();
      for (let left = 0; left < 40 && h.open.size; left++) {
        await tick();
        const atWork = [...h.open.keys()].find((id) => (asking.get(id) ?? []).every((entry) => entry.back));
        expect(atWork, `seed ${seed}: ${h.now()} wait for places that nobody has`).toBeDefined();
        await h.end(atWork as string);
      }
      expect((await h.result).length, `seed ${seed}`).toBe(tasks.length);
    }
  });
});
