import { describe, expect, it, vi } from "vitest";
import { FolderTurns } from "./turns.ts";

const never = new AbortController().signal;
const nothing = () => {};
/** Turns among conversations whose work a test begins and ends. */
function setup() {
  const works = new Map<string, object>();
  const turns = new FolderTurns((id) => works.get(id));
  return { turns, begin: (...ids: string[]) => ids.forEach((id) => works.set(id, {})), end: (id: string) => works.delete(id) };
}

describe("whose turn it is to change files in a folder", () => {
  it("is the first one's until its work ends, and its own helpers do not wait", async () => {
    const { turns, begin, end } = setup();
    begin("a", "b");
    const waiting = vi.fn();
    expect(await turns.take("papers", "a", never, waiting)).toBe(true);
    expect(await turns.take("papers", "a", never, waiting)).toBe(true);
    expect(waiting).not.toHaveBeenCalled();
    let came = false;
    const second = turns.take("papers", "b", never, waiting).then((got) => { came = true; return got; });
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(came).toBe(false);
    end("a");
    expect(await second).toBe(true);
    expect(waiting).toHaveBeenCalledTimes(1);
    begin("a");
    expect(await turns.take("papers", "a", never, nothing, 100)).toBe(false);
  });

  it("is apart for each folder", async () => {
    const { turns, begin } = setup();
    begin("a", "b");
    expect(await turns.take("papers", "a", never, nothing)).toBe(true);
    expect(await turns.take("music", "b", never, nothing, 0)).toBe(true);
  });

  it("does not come within the limit", async () => {
    const { turns, begin } = setup();
    begin("a", "b");
    await turns.take("papers", "a", never, nothing);
    const from = performance.now();
    expect(await turns.take("papers", "b", never, nothing, 100)).toBe(false);
    expect(performance.now() - from).toBeGreaterThanOrEqual(95);
  });

  it("ends with the work it was taken for, also when that conversation has begun something new", async () => {
    const { turns, begin, end } = setup();
    begin("a", "b");
    await turns.take("papers", "a", never, nothing);
    end("a");
    begin("a");
    expect(await turns.take("papers", "b", never, nothing, 0)).toBe(true);
  });

  it("goes to those who wait in the order they came", async () => {
    const { turns, begin, end } = setup();
    begin("a", "b", "c");
    await turns.take("papers", "a", never, nothing);
    const got: string[] = [];
    const second = turns.take("papers", "b", never, nothing).then(() => got.push("b"));
    await new Promise((resolve) => setTimeout(resolve, 100));
    end("a");
    // It comes when the folder is free, but somebody waited before it.
    const third = turns.take("papers", "c", never, nothing).then(() => got.push("c"));
    await second;
    expect(got).toEqual(["b"]);
    end("b");
    await third;
    expect(got).toEqual(["b", "c"]);
  });

  it("is not waited for after a stop, and whoever was stopped is in nobody's way", async () => {
    const { turns, begin, end } = setup();
    begin("a", "b", "c");
    await turns.take("papers", "a", never, nothing);
    const stop = new AbortController();
    const second = turns.take("papers", "b", stop.signal, nothing);
    const refused = expect(second).rejects.toThrow();
    const from = performance.now();
    stop.abort(new Error("Stopped."));
    await refused;
    expect(performance.now() - from).toBeLessThan(400);
    end("a");
    // Although "b" is at work still.
    expect(await turns.take("papers", "c", never, nothing, 0)).toBe(true);
    end("c");
    await expect(turns.take("papers", "b", stop.signal, nothing)).rejects.toThrow("Stopped.");
    begin("a");
    expect(await turns.take("papers", "a", never, nothing, 0)).toBe(true);
  });

  it("is in nobody's way either when it could not be said that it waits", async () => {
    const { turns, begin, end } = setup();
    begin("a", "b", "c");
    await turns.take("papers", "a", never, nothing);
    await expect(turns.take("papers", "b", never, () => { throw new Error("closed"); })).rejects.toThrow("closed");
    end("a");
    expect(await turns.take("papers", "c", never, nothing, 0)).toBe(true);
  });
});
