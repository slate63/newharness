import type { ChangesOverview } from "@newharness/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changes, loadChanges, revertFile, whyNoUndo } from "./changes.ts";
import { client } from "./session.ts";

const overview = (over: Partial<ChangesOverview> = {}): ChangesOverview => ({ source: "edits", why: "", reason: "", since: null, rewind: false, changes: [], ...over });

describe("the sentence above the changes", () => {
  it("says why nothing can be undone", () => {
    const said = (why: ChangesOverview["why"], reason = "") => whyNoUndo(overview({ why, reason }));
    expect(said("not-here")).toBe("This server cannot take snapshots. This is what the assistant wrote with its own tools. It cannot be undone here.");
    expect(said("too-large")).toBe("The workspace is larger than 2 GB, so there are no snapshots. Changes by commands are not in this list.");
    expect(said("failed", "no space left")).toBe("No snapshot could be taken: no space left");
    expect(said("expired")).toBe("The snapshots of this conversation are over 30 days old and gone.");
    expect(said("")).toBeNull();
    expect(said("nothing-yet")).toBeNull();
  });
  it("is the server's own where a place has one", () => {
    expect(whyNoUndo(overview({ why: "not-here", reason: "Ask Ada, who keeps this folder." }))).toBe("Ask Ada, who keeps this folder.");
  });
});

describe("the changes of the open conversation", () => {
  const asked: { method: string; answer: (value: unknown) => void }[] = [];
  beforeEach(() => {
    asked.length = 0;
    changes.set({ conversationId: null, overview: null, problem: null });
    vi.spyOn(client, "request").mockImplementation(((method: string) => new Promise((resolve) => { asked.push({ method, answer: resolve }); })) as never);
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it("are the whole answer of the server", async () => {
    const loading = loadChanges("a");
    expect(changes.get()).toEqual({ conversationId: "a", overview: null, problem: null });
    asked[0]?.answer(overview({ why: "expired" }));
    await loading;
    expect(asked[0]?.method).toBe("changes.overview");
    expect(changes.get().overview).toEqual(overview({ why: "expired" }));
  });

  it("are not replaced by an older answer that arrives late", async () => {
    const both = [loadChanges("a"), loadChanges("a")];
    asked[1]?.answer(overview({ why: "too-large" }));
    asked[0]?.answer(overview({ why: "nothing-yet" }));
    await Promise.all(both);
    expect(changes.get().overview?.why).toBe("too-large");
  });

  it("are asked for again after a file was put back", async () => {
    const loading = loadChanges("a");
    asked[0]?.answer(overview());
    await loading;
    const reverting = revertFile("a", "x.txt");
    asked[1]?.answer([]);
    await vi.waitFor(() => expect(asked.map(({ method }) => method)).toEqual(["changes.overview", "changes.revert", "changes.overview"]));
    asked[2]?.answer(overview({ source: "snapshots", why: "nothing-yet", rewind: true }));
    await reverting;
    expect(changes.get().overview?.source).toBe("snapshots");
  });
});
