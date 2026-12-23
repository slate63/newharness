import { expect, it } from "vitest";
import { Turns } from "./turns.ts";

const never = new AbortController().signal;
const refusal = () => new Error("stopped");
const settled = () => new Promise((resolve) => setImmediate(resolve));

function noted(turns: Turns) {
  const began: string[] = [];
  const ends = new Map<string, () => void>();
  const begin = (name: string, key: string, signal = never) => turns.take(key, signal, refusal).then((end) => { began.push(name); ends.set(name, end); });
  return { began, begin, end: (name: string) => ends.get(name)?.() };
}

it("so many go on at once, one for each person, and the next goes on when one ends", async () => {
  const { began, begin, end } = noted(new Turns(2));
  for (const [name, key] of [["a1", "ada"], ["a2", "ada"], ["b1", "bob"], ["c1", "cy"]] as const) void begin(name, key);
  await settled();
  expect(began).toEqual(["a1", "b1"]);
  end("b1");
  end("b1");
  await settled();
  expect(began).toEqual(["a1", "b1", "c1"]);
  end("a1");
  await settled();
  expect(began).toEqual(["a1", "b1", "c1", "a2"]);
});

it("whoever stops waiting is refused and takes no place", async () => {
  const { began, begin, end } = noted(new Turns(1));
  const stop = new AbortController();
  void begin("a", "ada");
  const left = begin("b", "bob", stop.signal);
  void begin("c", "cy");
  stop.abort();
  await expect(left).rejects.toThrow("stopped");
  await expect(begin("late", "dan", stop.signal)).rejects.toThrow("stopped");
  end("a");
  await settled();
  expect(began).toEqual(["a", "c"]);
});
