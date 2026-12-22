import { expect, it } from "vitest";
import { ModelQueue, priority } from "./queue.ts";

it("serves chats before jobs, and people in turn", async () => {
  const queue = new ModelQueue();
  const order: string[] = [];
  const work = async (user: string, level: 0 | 1 | 2, name: string) => { const lease = await queue.acquire(user, level); order.push(name); await new Promise((r) => setTimeout(r, 1)); lease.release(); };
  await Promise.all([
    work("a", priority.job, "a-job-1"), work("a", priority.job, "a-job-2"), work("a", priority.job, "a-job-3"), work("b", priority.job, "b-job"),
    work("b", priority.interactive, "b-chat"), work("a", priority.interactive, "a-chat"), work("a", priority.utility, "a-title"),
  ]);
  expect(order).toEqual(["a-job-1", "b-chat", "a-chat", "b-job", "a-job-2", "a-job-3", "a-title"]);
});
it("forgets a waiter that gives up, and reports a change of person", async () => {
  const queue = new ModelQueue();
  const first = await queue.acquire("a", 0);
  const abort = new AbortController();
  const gone = queue.acquire("a", 0, abort.signal);
  abort.abort(new Error("Stopped."));
  await expect(gone).rejects.toThrow("Stopped.");
  first.release();
  first.release();
  expect((await queue.acquire("b", 0)).changedUser).toBe(true);
});

/** Lets everything that can go on do so. */
const settle = () => new Promise((resolve) => setImmediate(resolve));
/** Watches who has the model. Each request ends when the test says so. */
function watch(queue: ModelQueue) {
  const running: string[] = [];
  const order: string[] = [];
  const ends = new Map<string, () => void>();
  let most = 0;
  const ask = (name: string, level: 0 | 1 | 2 = priority.interactive, signal?: AbortSignal, source?: string) => {
    const work = queue.acquire(name[0] as string, level, signal, source).then(async (lease) => {
      lease.ready();
      running.push(name); order.push(name);
      most = Math.max(most, running.length);
      expect(new Set(running.map((each) => each[0])).size, `one person at a time: ${running.join()}`).toBe(1);
      await new Promise<void>((resolve) => ends.set(name, resolve));
      running.splice(running.indexOf(name), 1);
      lease.release();
    });
    work.catch(() => undefined);
    return work;
  };
  const end = async (...names: string[]) => { for (const name of names) ends.get(name)?.(); await settle(); };
  return { ask, end, running, order, most: () => most };
}

it.each([1, 2, 4])("runs %i requests of one person side by side, and no more", async (capacity) => {
  const queue = new ModelQueue(capacity);
  const w = watch(queue);
  for (let i = 1; i <= 6; i++) void w.ask(`a${i}`);
  await settle();
  expect(w.running).toEqual(["a1", "a2", "a3", "a4"].slice(0, capacity));
  expect(queue.length).toBe(6);
  for (let i = 1; i <= 6; i++) await w.end(`a${i}`);
  expect([w.order, w.most(), queue.length]).toEqual([["a1", "a2", "a3", "a4", "a5", "a6"], capacity, 0]);
});
it("never runs two people together, and starts no more of one while another is next", async () => {
  const w = watch(new ModelQueue(3));
  for (const name of ["a1", "a2"]) void w.ask(name);
  await settle();
  void w.ask("b1");
  // A place is free, but it is B's turn.
  for (const name of ["a3", "a4", "b2"]) void w.ask(name);
  await settle();
  expect(w.running).toEqual(["a1", "a2"]);
  await w.end("a1");
  expect(w.running).toEqual(["a2"]);
  await w.end("a2");
  expect(w.running).toEqual(["b1"]);
  await w.end("b1");
  expect(w.running).toEqual(["a3"]);
  await w.end("a3");
  expect(w.running).toEqual(["b2"]);
  await w.end("b2");
  await w.end("a4");
  expect(w.order).toEqual(["a1", "a2", "b1", "a3", "b2", "a4"]);
});
it("lets a more urgent request of another person go first, and one's own chat before one's own jobs", async () => {
  const w = watch(new ModelQueue(2));
  for (const name of ["a1", "a2", "a3", "a4"]) void w.ask(name, priority.job);
  await settle();
  void w.ask("a-chat");
  await settle();
  await w.end("a1");
  expect(w.running).toEqual(["a2", "a-chat"]);
  void w.ask("b-chat");
  await w.end("a2");
  expect(w.running).toEqual(["a-chat"]);
  await w.end("a-chat");
  expect(w.running).toEqual(["b-chat"]);
  // B's title is less urgent than A's jobs, as it always was.
  void w.ask("b-title", priority.utility);
  await w.end("b-chat");
  expect(w.running).toEqual(["a3", "a4"]);
  await w.end("a3", "a4");
  expect(w.running).toEqual(["b-title"]);
});
it("follows a capacity that is lowered or raised while it works", async () => {
  const queue = new ModelQueue(3);
  const w = watch(queue);
  for (let i = 1; i <= 8; i++) void w.ask(`a${i}`);
  await settle();
  queue.setCapacity(1);
  await w.end("a1", "a2");
  expect(w.running).toEqual(["a3"]);
  await w.end("a3");
  expect(w.running).toEqual(["a4"]);
  // Nobody has to end before more can start.
  queue.setCapacity(4);
  await settle();
  expect(w.running).toEqual(["a4", "a5", "a6", "a7"]);
  // What makes no sense counts as one.
  queue.setCapacity(Number.NaN);
  await w.end("a4", "a5", "a6");
  expect(w.running).toEqual(["a7"]);
});
it("keeps to the smallest capacity where several connections lead to one model program", async () => {
  const queue = new ModelQueue();
  queue.setCapacity(4, "wide");
  const w = watch(queue);
  for (const name of ["a1", "a2"]) void w.ask(name, 0, undefined, "wide");
  void w.ask("a3", 0, undefined, "narrow");
  void w.ask("a4", 0, undefined, "wide");
  await settle();
  expect(w.running).toEqual(["a1", "a2"]);
  await w.end("a1", "a2");
  expect(w.running).toEqual(["a3"]);
  await w.end("a3");
  expect(w.running).toEqual(["a4"]);
});
it("goes on when one that waits gives up, also the one everybody waited for", async () => {
  const w = watch(new ModelQueue(2));
  void w.ask("a1");
  await settle();
  const abort = new AbortController();
  const gone = w.ask("b1", 0, abort.signal);
  void w.ask("a2");
  await settle();
  expect(w.running).toEqual(["a1"]);
  abort.abort(new Error("Stopped."));
  await expect(gone).rejects.toThrow("Stopped.");
  await settle();
  expect(w.running).toEqual(["a1", "a2"]);
});
it("holds a person's other requests until the first has emptied the slots", async () => {
  const queue = new ModelQueue(3);
  const first = await queue.acquire("a", 0);
  expect(first.changedUser).toBe(false);
  const [one, two] = [queue.acquire("b", 0), queue.acquire("b", 0)];
  first.release();
  const lease = await one;
  expect(lease.changedUser).toBe(true);
  let started = false;
  void two.then(() => { started = true; });
  await settle();
  expect(started).toBe(false);
  lease.ready();
  expect((await two).changedUser).toBe(false);
  // One that ends before it said so does not leave the others waiting.
  lease.release();
  (await two).release();
  const again = [queue.acquire("a", 0), queue.acquire("a", 0)] as const;
  (await again[0]).release();
  expect((await again[1]).changedUser).toBe(false);
});
