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
