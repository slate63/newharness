import type { MadeFile } from "@newharness/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fileNamed, files, filesChanged, loadFiles } from "./files.ts";
import { client } from "./session.ts";

const file = (path: string, over: Partial<MadeFile> = {}): MadeFile => ({ id: path, conversationId: "a", eventId: null, place: "chat", name: path.split("/").at(-1) ?? "", path, mediaType: "text/csv", bytes: 1, picture: null, changedAt: "", gone: false, ...over });

describe("a file that a reply names", () => {
  const list = [file("/workspace/a.csv"), file("/workspace/one/b.csv"), file("/received/b.csv", { place: "tool" })];
  it("is found by its whole path, or by its name", () => {
    expect(fileNamed(list, "/workspace/a.csv")).toBe(list[0]);
    expect(fileNamed(list, "a.csv")).toBe(list[0]);
    expect(fileNamed(list, "/received/b.csv")).toBe(list[2]);
  });
  it("is not guessed", () => {
    for (const text of ["b.csv", "a.cs", "a.csv ", "A.csv", "workspace/a.csv", "one/b.csv", ""]) expect(fileNamed(list, text), text).toBeNull();
  });
});

describe("the list of the open conversation", () => {
  const asked: { id: string; answer: (list: MadeFile[]) => void; fail: () => void }[] = [];
  beforeEach(() => {
    vi.useFakeTimers();
    asked.length = 0;
    files.set({ conversationId: null, list: null, bytes: 0, more: false, problem: null, shown: null });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(client, "request").mockImplementation(((_method: string, { conversationId: id }: { conversationId: string }) => new Promise((resolve, reject) => {
      asked.push({ id, answer: (list) => resolve({ files: list, bytes: list.length, more: false }), fail: () => reject(new Error("no")) });
    })) as never);
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
  const loaded = async (id = "a"): Promise<void> => { const loading = loadFiles(id); asked.at(-1)?.answer([]); await loading; };

  it("is asked for once when a step tells of its files twice", async () => {
    await loaded();
    filesChanged("a");
    filesChanged("a");
    await vi.runAllTimersAsync();
    expect(asked).toHaveLength(2);
    asked[1]?.answer([file("/workspace/a.csv")]);
    await vi.runAllTimersAsync();
    expect(files.get().list).toHaveLength(1);
    expect(asked).toHaveLength(2);
  });

  it("is asked for once more when files change while the answer is on its way", async () => {
    await loaded();
    filesChanged("a");
    await vi.runAllTimersAsync();
    for (let times = 0; times < 3; times++) { filesChanged("a"); await vi.runAllTimersAsync(); }
    expect(asked).toHaveLength(2);
    asked[1]?.answer([file("/workspace/a.csv")]);
    await vi.runAllTimersAsync();
    expect(asked).toHaveLength(3);
    asked[2]?.answer([]);
    await vi.runAllTimersAsync();
    expect(files.get().list).toEqual([]);
  });

  it("belongs to the conversation that is open, whichever answer comes last", async () => {
    void loadFiles("a");
    void loadFiles("b");
    asked[0]?.answer([file("/workspace/a.csv")]);
    await vi.runAllTimersAsync();
    expect(files.get()).toMatchObject({ conversationId: "b", list: null });
    expect(asked.map(({ id }) => id)).toEqual(["a", "b"]);
    asked[1]?.answer([]);
    await vi.runAllTimersAsync();
    expect(files.get().list).toEqual([]);
    filesChanged("a");
    await vi.runAllTimersAsync();
    expect(asked).toHaveLength(2);
  });

  it("keeps what it had when it cannot be asked for, and says why", async () => {
    void loadFiles("a");
    asked[0]?.answer([file("/workspace/a.csv")]);
    await vi.runAllTimersAsync();
    void loadFiles("a");
    asked[1]?.fail();
    await vi.runAllTimersAsync();
    expect(files.get()).toMatchObject({ list: [{ name: "a.csv" }], problem: expect.any(String) });
  });
});
