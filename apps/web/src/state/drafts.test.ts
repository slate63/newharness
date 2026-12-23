import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { addSources, attachMade, changeDraft, draftOf, drafts, newChat, removeFile, sendDraft, sendToFork, startChat, takeBack, type DraftFile } from "./drafts.ts";
import { RequestError } from "../protocol-client.ts";
import { comments } from "./comments.ts";
import { client, session } from "./session.ts";
import type { LineComment } from "@newharness/protocol";
import { toasts } from "./toasts.ts";

const asked: [string, unknown][] = [];
let answer: { resolve: (value: unknown) => void; reject: (error: Error) => void };
beforeEach(() => {
  asked.length = 0;
  drafts.set({});
  comments.set({ conversationId: null, list: [] });
  toasts.set({ list: [] });
  session.set({ phase: "signed-in", notice: null });
  vi.stubGlobal("location", { hash: "" });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  // Making a conversation takes until the test answers; everything else is done at once.
  vi.spyOn(client, "request").mockImplementation(((method: string, params: unknown) => {
    asked.push([method, params]);
    return /fork|create/.test(method) ? new Promise((resolve, reject) => { answer = { resolve, reject }; }) : Promise.resolve({});
  }) as never);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const write = (id: string, text: string): void => changeDraft(id, (draft) => ({ ...draft, text }));
const textOf = (id: string): string => draftOf(drafts.get(), id).text;
const file: DraftFile = { key: 1, name: "a.txt", source: { type: "resource", connectorId: "c", uri: "u" }, uploaded: { id: "file" } as DraftFile["uploaded"], private: false, progress: 1 };

it("takes the message out of the box before the fork is there, and keeps what is written meanwhile", async () => {
  write("a", "to the fork");
  const forking = sendToFork("a");
  expect(textOf("a")).toBe("");
  write("a", "written meanwhile");
  answer.resolve({ id: "b", updatedAt: "" });
  await forking;
  expect(asked.filter(([method]) => method === "conversations.send")).toEqual([["conversations.send", { id: "b", text: "to the fork" }]]);
  expect(textOf("a")).toBe("written meanwhile");
  await sendDraft("a");
  expect(asked.at(-1)).toEqual(["conversations.send", { id: "a", text: "written meanwhile" }]);
});

it.each([["a", sendToFork], [newChat, () => startChat({ kind: "chat" })]] as const)("puts the message and its files back when %s cannot go on elsewhere", async (id, start) => {
  changeDraft(id, () => ({ text: "first", files: [file] }));
  const starting = start(id);
  write(id, "second");
  answer.reject(new Error("no room"));
  await starting;
  expect(draftOf(drafts.get(), id)).toEqual({ text: "first\nsecond", files: [file] });
  expect(toasts.get().list).toHaveLength(1);
  // The copy on the server is still the draft's.
  expect(asked.map(([method]) => method)).not.toContain("attachments.remove");
});

it("leaves nothing for the next person when somebody signs out meanwhile", async () => {
  write("a", "private words");
  const forking = sendToFork("a");
  drafts.set({});
  session.set({ phase: "signed-out", notice: null });
  answer.reject(new Error("closed"));
  await forking;
  expect(textOf("a")).toBe("");
});

it("keeps what is written in the fork while the files are on their way there", async () => {
  changeDraft("a", () => ({ text: "first", files: [file] }));
  const forking = sendToFork("a");
  let arrived: (value: unknown) => void = () => undefined;
  vi.mocked(client.request).mockImplementation(((method: string, params: unknown) => {
    asked.push([method, params]);
    return method === "connectors.attachResource" ? new Promise((resolve) => { arrived = resolve; }) : Promise.resolve({});
  }) as never);
  answer.resolve({ id: "b", updatedAt: "" });
  await vi.waitFor(() => expect(asked.map(([method]) => method)).toContain("connectors.attachResource"));
  const second: DraftFile = { ...file, key: 2, name: "b.txt" };
  changeDraft("b", (draft) => ({ text: "typed meanwhile", files: [...draft.files, second] }));
  arrived({ id: "copy" });
  await forking;
  expect(asked.filter(([method]) => method === "conversations.send")).toEqual([["conversations.send", { id: "b", text: "first", attachments: ["copy"] }]]);
  expect(draftOf(drafts.get(), "b")).toEqual({ text: "typed meanwhile", files: [second] });
});

it("takes a message back however often the connection is cut on the way, unless the model read it", async () => {
  vi.useFakeTimers();
  try {
    for (const [end, text] of [[undefined, "taken"], [new RequestError("conflict", "read"), ""]] as const) {
      drafts.set({});
      let cuts = 3;
      vi.mocked(client.request).mockImplementation((() => (cuts-- > 0 ? Promise.reject(new RequestError("disconnected", "")) : end ? Promise.reject(end) : Promise.resolve({}))) as never);
      const taking = takeBack("a", { id: "m", text: "taken", attachments: [] });
      await vi.advanceTimersByTimeAsync(5000);
      await taking;
      expect(textOf("a")).toBe(text);
    }
  } finally { vi.useRealTimers(); }
});

it("attaches a file the conversation made, and in a fork the copy that belongs to it", async () => {
  const made = { name: "a.csv", path: "/workspace/a.csv" };
  const answers: Record<string, unknown> = { "files.list": { files: [{ id: "other", path: "/workspace/b.csv" }, { id: "copy", path: made.path }] }, "files.attach": { id: "attached" }, "conversations.fork": { id: "b", updatedAt: "" } };
  vi.mocked(client.request).mockImplementation(((method: string, params: unknown) => { asked.push([method, params]); return Promise.resolve(answers[method] ?? {}); }) as never);
  attachMade("a", { ...made, id: "original", conversationId: "a" });
  await vi.waitFor(() => expect(draftOf(drafts.get(), "a").files).toMatchObject([{ name: "a.csv", uploaded: { id: "attached" } }]));
  expect(asked).toEqual([["files.attach", { conversationId: "a", id: "original" }]]);
  await sendToFork("a");
  expect(asked).toContainEqual(["files.attach", { conversationId: "b", id: "copy" }]);
  expect(asked.at(-1)).toEqual(["conversations.send", { id: "b", text: "", attachments: ["attached"] }]);
});

it("sends all parts of a resource with the message, and removes them together", async () => {
  const uploaded = { id: "one", others: [{ id: "two" }, { id: "three" }] } as DraftFile["uploaded"];
  changeDraft("a", () => ({ text: "look", files: [{ ...file, uploaded }] }));
  await sendDraft("a");
  expect(asked).toEqual([["conversations.send", { id: "a", text: "look", attachments: ["one", "two", "three"] }]]);
  asked.length = 0;
  changeDraft("a", () => ({ text: "", files: [{ ...file, uploaded }] }));
  removeFile("a", file.key);
  expect(asked.map(([method, params]) => [method, (params as { id: string }).id])).toEqual([["attachments.remove", "one"], ["attachments.remove", "two"], ["attachments.remove", "three"]]);
});

it("counts every part of a resource towards the files of a message, and lets go of one that is too many", async () => {
  const parts = (name: string, count: number) => ({ id: `${name}0`, others: Array.from({ length: count - 1 }, (_, index) => ({ id: `${name}${index + 1}` })) }) as DraftFile["uploaded"];
  changeDraft("a", () => ({ text: "", files: [{ ...file, key: 101, uploaded: parts("first", 10) }, { ...file, key: 102, uploaded: parts("second", 9) }] }));
  vi.mocked(client.request).mockImplementation(((method: string, params: unknown) => { asked.push([method, params]); return Promise.resolve(method === "connectors.attachResource" ? parts("third", 2) : {}); }) as never);
  addSources("a", [{ name: "notes", source: file.source }]);
  await vi.waitFor(() => expect(toasts.get().list).toHaveLength(1));
  expect(draftOf(drafts.get(), "a").files.map(({ key }) => key)).toEqual([101, 102]);
  expect(asked.filter(([method]) => method === "attachments.remove").map(([, params]) => (params as { id: string }).id)).toEqual(["third0", "third1"]);
  changeDraft("a", (draft) => ({ ...draft, files: [...draft.files, { ...file, key: 103, uploaded: parts("last", 1) }] }));
  addSources("a", [{ name: "one more", source: file.source }]);
  expect(draftOf(drafts.get(), "a").files).toHaveLength(3);
});

const comment = (index: number, quote = "x"): LineComment => ({ id: `c${index}`, version: 1, conversationId: "a", target: { kind: "file", path: "a.ts", side: "new", from: 1, to: 1, quote, hash: "" }, text: "y", state: "draft", eventId: null });
const waiting = (count: number, quote?: string) => comments.set({ conversationId: "a", list: Array.from({ length: count }, (_, index) => comment(index, quote)) });
const sent = () => asked.flatMap(([method, params]) => (method === "conversations.send" ? [params as { id: string; text: string; comments?: string[] }] : []));

it("sends the comments that wait along with the message, more than fit into one in several", async () => {
  waiting(60);
  write("a", "look at these");
  await sendDraft("a");
  expect(sent().map(({ text, comments: with_ }) => [text, with_?.length])).toEqual([["look at these", 50], ["", 10]]);
  expect(new Set(sent().flatMap((each) => each.comments)).size).toBe(60);
  // At once, so that a second click does not send them again.
  expect(comments.get().list.filter((each) => each.state === "draft")).toEqual([]);

  asked.length = 0;
  waiting(20, "q".repeat(3999));
  await sendDraft("a");
  expect(sent().map((each) => each.comments?.length)).toEqual([10, 10]);
});

it("leaves the comments of another conversation alone", async () => {
  waiting(1);
  write("b", "hello");
  await sendDraft("b");
  expect(sent()).toEqual([{ id: "b", text: "hello" }]);
});

it("stops at the part that fails, puts the message back only when none of it went, and asks which comments still wait", async () => {
  for (const [failing, left] of [[1, "first"], [2, ""]] as const) {
    asked.length = 0;
    drafts.set({});
    waiting(120);
    write("a", "first");
    vi.mocked(client.request).mockImplementation(((method: string, params: unknown) => {
      asked.push([method, params]);
      if (method === "comments.list") return Promise.resolve([comment(1)]);
      return method === "conversations.send" && sent().length === failing ? Promise.reject(new RequestError("invalid", "No.")) : Promise.resolve({ eventId: "e" });
    }) as never);
    await sendDraft("a");
    expect(sent()).toHaveLength(failing);
    expect(textOf("a")).toBe(left);
    await vi.waitFor(() => expect(comments.get().list).toHaveLength(1));
  }
});

it("leaves the box empty when a message that was only comments is taken back", async () => {
  waiting(1);
  vi.mocked(client.request).mockImplementation((() => Promise.resolve({ eventId: "e" })) as never);
  await sendDraft("a");
  await takeBack("a", { id: "e", text: "Please act on my comments.", attachments: [] });
  expect(textOf("a")).toBe("");
});
