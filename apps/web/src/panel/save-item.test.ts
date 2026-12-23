import { applyChanges, type TextChange } from "@newharness/documents";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changesBetween } from "../editor/rebase.ts";
import { RequestError } from "../protocol-client.ts";
import { createSaver, type Draft, type Saver } from "./save-item.ts";

const conflict = "This was changed meanwhile. Load the newest version and try again.";
type Fault = "refused" | "no connection" | "answer lost" | "gone";

/** One text on a pretended server. The number of a version is its hash. */
function pretendServer(first: string) {
  let hash = 1;
  const server = {
    text: first, by: "model" as "model" | "user", saves: [] as string[], loads: 0, faults: [] as Fault[], hash: () => String(hash),
    write(text: string, by: "model" | "user") { server.text = text; server.by = by; hash++; },
    async send(baseHash: string, change: TextChange): Promise<string> {
      const fault = server.faults.shift();
      if (fault === "no connection") throw new RequestError("disconnected", "");
      if (fault === "refused") throw new RequestError("refused", "There is no room left.");
      if (fault === "gone") throw new RequestError("not-found", "That is not there.");
      if (baseHash !== String(hash)) throw new RequestError("conflict", conflict);
      server.write(applyChanges(server.text, [change]), "user");
      server.saves.push(server.text);
      if (fault === "answer lost") throw new RequestError("disconnected", "");
      return String(hash);
    },
    async load() { server.loads++; return { text: server.text, hash: String(hash), by: server.by }; },
  };
  return server;
}

/** An editor and its saver, as the panel joins them. */
function open(server: ReturnType<typeof pretendServer>) {
  const drafts: (Draft | null)[] = [];
  const page = { text: server.text, drafts, saver: null as unknown as Saver, type(next: string) { const changes = changesBetween(page.text, next); page.text = next; page.saver.change(changes); } };
  page.saver = createSaver({ text: server.text, hash: server.hash() }, {
    send: server.send, load: server.load, hold: (draft) => drafts.push(draft), changed: (changes) => { page.text = applyChanges(page.text, changes); },
  });
  return page;
}
const pass = (milliseconds: number) => vi.advanceTimersByTimeAsync(milliseconds);

describe("saving while somebody types", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("saves a second and a half after the last change", async () => {
    const server = pretendServer("one"), page = open(server);
    expect(page.saver.state().status).toBe("saved");
    page.type("one t");
    expect(page.saver.state().status).toBe("saving");
    await pass(1400);
    page.type("one two");
    await pass(1400);
    expect(server.saves).toEqual([]);
    await pass(100);
    expect(server.saves).toEqual(["one two"]);
    expect(page.saver.state().status).toBe("saved");
    await pass(60_000);
    expect(server.saves).toHaveLength(1);
  });
  it("saves every ten seconds while the typing goes on", async () => {
    const server = pretendServer(""), page = open(server);
    for (let i = 0; i < 25; i++) { page.type(`${page.text}x`); await pass(1000); }
    expect(server.saves.map((text) => text.length)).toEqual([10, 20]);
    await pass(500);
    expect(server.saves.at(-1)).toHaveLength(25);
  });
  it("saves at once when the editor is left, also what came while a save was on its way", async () => {
    const server = pretendServer("a"), page = open(server);
    page.type("ab");
    const first = page.saver.flush();
    page.type("abc");
    await Promise.all([first, page.saver.flush()]);
    expect(server.saves).toEqual(["ab", "abc"]);
    expect(page.saver.state().status).toBe("saved");
  });
  it("does nothing for a text that is as it was", async () => {
    const server = pretendServer("a"), page = open(server);
    page.type("ab");
    page.type("a");
    expect(page.saver.state().status).toBe("saved");
    await page.saver.flush();
    await pass(20_000);
    expect(server.saves).toEqual([]);
    expect(page.drafts.at(-1)).toBeNull();
  });

  it("moves the changes over a newer text and saves again", async () => {
    const server = pretendServer("first\nsecond\nthird"), page = open(server);
    page.type("first\nsecond\nthird, mine");
    server.write("first, theirs\nsecond\nthird", "model");
    await page.saver.flush();
    expect(server.text).toBe("first, theirs\nsecond\nthird, mine");
    expect(page.text).toBe(server.text);
    expect(page.saver.state()).toMatchObject({ status: "saved", clash: null });
  });
  it("keeps both texts where both changed one line, and says where and who", async () => {
    const server = pretendServer("first\nsecond"), page = open(server);
    page.type("first\nmine");
    server.write("first\ntheirs", "model");
    await page.saver.flush();
    expect(server.text).toBe("first\ntheirs\nmine");
    expect(page.text).toBe(server.text);
    expect(page.saver.state().clash).toEqual({ line: 2, by: "model" });
    page.saver.clashSeen();
    expect(page.saver.state().clash).toBeNull();
  });
  it("gives up after five more tries with the server's sentence, and keeps the text", async () => {
    const server = pretendServer("a"), page = open(server);
    let sent = 0;
    const saver = createSaver({ text: "a", hash: "1" }, { ...server, send: async () => { sent++; throw new RequestError("conflict", conflict); }, hold: (draft) => page.drafts.push(draft), changed: () => undefined });
    saver.change([[1, 1, "b"]]);
    await saver.flush();
    expect(sent).toBe(6);
    expect(saver.state()).toMatchObject({ status: "refused", problem: conflict });
    expect(saver.text()).toBe("ab");
    expect(page.drafts.at(-1)).toMatchObject({ text: "ab" });
  });
  it("brings in what changed elsewhere although nobody types", async () => {
    const server = pretendServer("a"), page = open(server);
    server.write("a\nb", "model");
    page.saver.news(server.hash());
    await pass(0);
    expect(page.text).toBe("a\nb");
    // News of its own saves is no news.
    page.type("a\nb\nc");
    await page.saver.flush();
    page.saver.news(server.hash());
    await pass(0);
    expect(server.loads).toBe(1);
  });

  it("keeps the text without a connection, says so, and saves it when there is one", async () => {
    const server = pretendServer("a"), page = open(server);
    server.faults = ["no connection", "no connection"];
    page.type("ab");
    await pass(1500);
    expect(page.saver.state().status).toBe("offline");
    page.type("abc");
    expect(page.saver.state().status, "it is not said to be saving before it is").toBe("offline");
    await pass(1500);
    expect(page.drafts.at(-1)).toEqual({ text: "abc", hash: "1", back: [1, 3, ""] });
    await page.saver.look();
    expect(server.text).toBe("abc");
    expect(page.saver.state().status).toBe("saved");
    expect(page.drafts.at(-1)).toBeNull();
  });
  it("knows its own text again when only the answer was lost", async () => {
    const server = pretendServer("line"), page = open(server);
    server.faults = ["answer lost"];
    page.type("line one");
    await page.saver.flush();
    page.type("line one and two");
    await page.saver.look();
    expect(server.text).toBe("line one and two");
    expect(page.saver.state()).toMatchObject({ status: "saved", clash: null });
  });
  it("takes back what was undone after a save whose answer was lost", async () => {
    const server = pretendServer("a"), page = open(server);
    server.faults = ["answer lost"];
    page.type("ab");
    await page.saver.flush();
    page.type("a");
    expect(page.saver.state().status).toBe("offline");
    await page.saver.look();
    expect(server.text).toBe("a");
    expect(page.saver.state().status).toBe("saved");
  });
  it("gives the server's reason when it refuses, keeps the text, and tries again with the next change", async () => {
    const server = pretendServer("a"), page = open(server);
    server.faults = ["refused"];
    page.type("ab");
    await pass(1500);
    expect(page.saver.state()).toMatchObject({ status: "refused", problem: "There is no room left." });
    expect(page.drafts.at(-1)).toMatchObject({ text: "ab" });
    page.type("abc");
    await pass(1500);
    expect(server.text).toBe("abc");
    expect(page.saver.state()).toMatchObject({ status: "saved", problem: "" });
  });
  it("keeps the text of an item that is gone, and sends nothing more", async () => {
    const server = pretendServer("a"), page = open(server);
    server.faults = ["gone"];
    page.type("ab");
    await pass(1500);
    expect(page.saver.state().status).toBe("gone");
    page.saver.change([[2, 2, "c"]]);
    await pass(20_000);
    expect(page.saver.text()).toBe("ab");
    expect(server.saves).toEqual([]);
  });

  it("goes on with a text from before as if it had just been typed", async () => {
    const server = pretendServer("one\ntwo\nthree");
    const page = open(server);
    server.faults = ["no connection"];
    page.type("one\ntwo\nthree, mine");
    await page.saver.flush();
    const draft = page.drafts.at(-1)!;
    server.write("one, theirs\ntwo\nthree", "model");
    const saver = createSaver({ text: applyChanges(draft.text, draft.back ? [draft.back] : []), hash: draft.hash }, { ...server, hold: () => undefined, changed: () => undefined }, draft.text);
    expect(saver.state().status).toBe("saving");
    await saver.flush();
    expect(server.text).toBe("one, theirs\ntwo\nthree, mine");
    expect(saver.state().clash).toBeNull();
  });
});

it("loses no word of two people who type at once, with refusals, lost answers and a broken connection", async () => {
  const pause = () => new Promise<void>((resolve) => { setImmediate(resolve); });
  let seed = 7;
  const random = (below: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * below); };
  for (let round = 0; round < 150; round++) {
    const server = pretendServer(Array.from({ length: 6 }, (_unused, index) => `line ${index}`).join("\n"));
    const pages = [open(server), open(server)];
    const words: string[] = [];
    for (let step = 0; step < 20; step++) {
      const page = pages[random(2)]!;
      const what = random(6);
      if (what < 3) {
        const lines = page.text.split("\n"), at = random(lines.length), word = `w${round}x${step}`;
        words.push(word);
        if (what === 0) lines.splice(at, 0, word); else lines[at] += ` ${word}`;
        page.type(lines.join("\n"));
      } else if (what === 3) void page.saver.flush();
      else if (what === 4) server.faults.push((["refused", "no connection", "answer lost"] as const)[random(3)]!);
      else page.saver.news(server.hash());
      if (random(2)) await pause();
    }
    server.faults = [];
    for (let again = 0; again < 3; again++) for (const page of pages) await page.saver.look();
    for (const page of pages) { expect(page.saver.state().status).toBe("saved"); expect(page.text).toBe(server.text); expect(page.saver.text()).toBe(server.text); page.saver.stop(); }
    for (const word of words) expect(server.text, `round ${round}`).toMatch(new RegExp(`\\b${word}\\b`));
  }
});
