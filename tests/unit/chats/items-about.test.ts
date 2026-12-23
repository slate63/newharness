import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { holdsOutsideText } from "../../../packages/core/src/conversation/outside-text.ts";
import type { PanelItem, Params } from "../../../packages/protocol/src/index.ts";
import { TestClient } from "../../fixtures/client.ts";
import type { FakeReply, FakeRequest } from "../../fixtures/fake-model.ts";
import { startLeaving, stepsOf } from "../../fixtures/leaving.ts";

/** A passage of a side-panel item that goes with a message. */
const cleanup: (() => unknown)[] = [];
let h: Awaited<ReturnType<typeof startLeaving>>;
beforeAll(async () => { h = await startLeaving(cleanup); });
afterAll(async () => { for (const stop of cleanup.splice(0)) await stop(); });
beforeEach(() => { h.server.model.requests.length = 0; h.server.model.script = () => ({ text: "Fine." }); });

const make = (id: string, content: string, title = "Plan") => h.ada.call("panel.create", { conversationId: id, type: "markdown", title, content });
const content = async (id: string, item: { id: string }) => (await h.ada.call("panel.content", { conversationId: id, id: item.id })).content;
const save = async (id: string, item: { id: string }, text: string) => {
  const { hash } = await h.ada.call("panel.content", { conversationId: id, id: item.id });
  return h.ada.call("panel.save", { conversationId: id, id: item.id, baseHash: hash, content: text });
};
const newest = (item: PanelItem) => item.versions.at(-1)?.hash as string;
const mark = (item: PanelItem, text: string, whole: string): Params<"conversations.send">["about"] => { const from = whole.indexOf(text); return { itemId: item.id, baseHash: newest(item), from, to: from + text.length }; };
const told = (request: FakeRequest | undefined) => (request?.messages ?? []).flatMap((message) => (message.role === "user" ? [String(message.content)] : []));
const results = (id: string) => h.space.storeFor(id).path(id).flatMap((event) => (event.kind === "tool" ? [event.body.text] : []));
const messages = (id: string) => h.space.storeFor(id).path(id).flatMap((event) => (event.kind === "user" ? [event.body] : []));
/** Has the model make these calls of `panel` for the next message, one in each step. */
const edits = (...calls: Record<string, unknown>[]) => {
  h.server.model.script = (request): FakeReply => { const args = calls[stepsOf(request)]; return args ? { calls: [{ name: "panel", args: { action: "edit", ...args } }] } : { text: "Done." }; };
};
const missing = "Give old_text: a passage copied exactly.";
const changed = "The passage the user pointed at has changed. Give old_text.";

const plan = "# Trip\n\n- Tea\n\nThe budget is 900 euros.\n\n- Tea\n";

describe("the message", () => {
  it("begins with the passage, then holds the person's words, and is the same for ever", async () => {
    const id = await h.chat();
    const item = await make(id, plan);
    await h.ada.say(id, "shorter", { about: mark(item, "The budget is 900 euros.", plan) });
    const wanted = `About this part of "Plan" (item ${item.id}, version 1):\n<source name="Plan">\nThe budget is 900 euros.\n</source>\n\nshorter`;
    const first = told(h.server.model.requests.find((request) => told(request).some((text) => text.includes("shorter"))));
    // Only the date stands before it, as before every first message.
    expect(first[0]?.replace(/^Today is .*\n\n/, "").startsWith(wanted)).toBe(true);
    await save(id, item, "all new");
    await h.ada.call("panel.update", { conversationId: id, id: item.id, title: "Other" });
    await h.ada.say(id, "and now?");
    expect(told(h.server.model.requests.at(-1))[0]).toBe(first[0]);
  });

  it("holds the passage beside attached files too", async () => {
    const id = await h.chat();
    const item = await make(id, plan);
    await h.ada.say(id, "use this", { about: mark(item, "- Tea", plan), attachments: [await h.attach(id)] });
    expect(told(h.server.model.requests.at(-1))[0]).toMatch(/About this part of "Plan" .*\n<source name="Plan">\n- Tea\n<\/source>\n\nuse this\n\n<source name="report.txt"/);
  });

  it("is refused, and nothing is sent, when the item changed, the passage is too long or there are no words", async () => {
    const id = await h.chat();
    const text = "x".repeat(8001);
    const item = await make(id, text);
    const about = (to: number) => ({ itemId: item.id, baseHash: newest(item), from: 0, to });
    await expect(h.ada.call("conversations.send", { id, text: "shorter", about: about(8001) })).rejects.toThrow("Mark a shorter passage: at most 8,000 characters.");
    await expect(h.ada.call("conversations.send", { id, text: " ", about: about(10) })).rejects.toThrow("Write a message first.");
    await save(id, item, "other");
    await expect(h.ada.call("conversations.send", { id, text: "shorter", about: about(10) })).rejects.toMatchObject({ code: "conflict", message: "“Plan” has changed. Mark the passage again." });
    expect([messages(id), h.server.model.requests]).toEqual([[], []]);
  });

  it("cannot name an item of another conversation or person", async () => {
    const [id, other] = [await h.chat(), await h.chat()];
    const item = await make(other, plan);
    const about = mark(item, "- Tea", plan);
    await expect(h.ada.call("conversations.send", { id, text: "x", about })).rejects.toMatchObject({ code: "not-found" });
    const { code } = await h.ada.confirmed("users.invite", { role: "member" });
    const bob = new TestClient(h.server.port);
    await bob.signIn("invitation", { code, username: "bob", password: bob.password });
    await bob.connect();
    cleanup.unshift(() => bob.close());
    const { id: his } = await bob.call("conversations.create", { kind: "chat" });
    await expect(bob.call("conversations.send", { id: his, text: "x", about })).rejects.toMatchObject({ code: "not-found" });
    await expect(bob.call("conversations.send", { id: other, text: "x", about })).rejects.toMatchObject({ code: "not-found" });
    expect(messages(id)).toEqual([]);
  });

  it("shows its passage while it waits, and brings it along when it is read", async () => {
    const id = await h.chat();
    const item = await make(id, plan);
    h.server.model.script = (request) => (stepsOf(request) || told(request).some((text) => text.includes("shorter")) ? { text: "Done." } : { calls: [{ name: "ask_user", args: { question: "Which?" } }] });
    await h.ada.call("conversations.send", { id, text: "start" });
    const open = () => h.ada.call("conversations.open", { id });
    await expect.poll(async () => (await open()).pending.length).toBe(1);
    await h.ada.call("conversations.send", { id, text: "shorter", about: mark(item, "- Tea", plan) });
    const view = await open();
    const about = { itemId: item.id, version: 1, title: "Plan", text: "- Tea", from: plan.indexOf("- Tea"), outside: false };
    expect(view.queued).toMatchObject([{ text: "shorter", about }]);
    await h.ada.call("conversations.answer", { id, requestId: view.pending[0]?.id as string, answer: { kind: "question", text: "this" } });
    await h.ada.settled(id);
    expect(messages(id).at(-1)).toMatchObject({ text: "shorter", about });
    expect(told(h.server.model.requests.at(-1)).at(-1)).toContain("- Tea\n</source>\n\nshorter");
  });
});

describe("an edit without old_text", () => {
  it("changes just the place that was marked, also when the same words stand elsewhere", async () => {
    const id = await h.chat();
    const item = await make(id, plan);
    const from = plan.lastIndexOf("- Tea");
    edits({ id: item.id, new_text: "- Milk" });
    await h.ada.say(id, "milk instead", { about: { itemId: item.id, baseHash: newest(item), from, to: from + 5 } });
    expect(await content(id, item)).toBe("# Trip\n\n- Tea\n\nThe budget is 900 euros.\n\n- Milk\n");
    // Asked for once more, there is nothing left that was pointed at.
    edits({ id: item.id, new_text: "- Water" });
    await h.ada.say(id, "again");
    expect(results(id).at(-1)).toBe(missing);
  });

  it("replaces a passage of 8,000 characters whole in a long document", async () => {
    const id = await h.chat();
    const [start, passage, end] = ["a".repeat(11_000), "b".repeat(8000), "c".repeat(11_000)] as const;
    const item = await make(id, start + passage + end);
    edits({ new_text: "short" });
    await h.ada.say(id, "shorter", { about: mark(item, passage, start + passage + end) });
    expect(await content(id, item)).toBe(`${start}short${end}`);
    expect(results(id)).toHaveLength(1);
  });

  it("never replaces a passage that changed since it was marked", async () => {
    const id = await h.chat();
    const item = await make(id, plan);
    const theirs = plan.replace("900", "800");
    let done = false;
    h.server.model.script = (): FakeReply => {
      if (done) return { text: "Done." };
      done = true;
      h.services.panel.save(h.space, id, item.id, newest(item), { content: theirs });
      return { calls: [{ name: "panel", args: { action: "edit", new_text: "No budget." } }] };
    };
    await h.ada.say(id, "shorter", { about: mark(item, "The budget is 900 euros.", plan) });
    expect([results(id), await content(id, item)]).toEqual([[changed], theirs]);
  });

  it("replaces it once, also when the new passage begins with the old one", async () => {
    const id = await h.chat();
    const item = await make(id, plan);
    const more = { new_text: "The budget is 900 euros.\nIt was more." };
    edits(more, more);
    await h.ada.say(id, "say more", { about: mark(item, "The budget is 900 euros.", plan) });
    expect(results(id)[1]).toBe(changed);
    expect(await content(id, item)).toBe(plan.replace("euros.", "euros.\nIt was more."));
  });

  it("does so on a branch that answers the message again only when the passage is there again", async () => {
    const id = await h.chat();
    const item = await make(id, plan);
    edits({ new_text: "Free." });
    const { events } = await h.ada.say(id, "shorter", { about: mark(item, "The budget is 900 euros.", plan) });
    const eventId = events.find((event) => event.kind === "user")?.id as string;
    await h.ada.call("conversations.regenerate", { id, eventId });
    await h.ada.settled(id);
    expect(results(id)).toEqual([changed]);
    await h.ada.call("panel.restore", { conversationId: id, id: item.id, version: 1 });
    await h.ada.call("conversations.regenerate", { id, eventId });
    await h.ada.settled(id);
    expect(await content(id, item)).toBe(plan.replace("The budget is 900 euros.", "Free."));
  });

  it("asks for old_text when another item is named, or the part stands in the source twice", async () => {
    const id = await h.chat();
    const [item, other] = [await make(id, plan), await make(id, plan, "Other")];
    edits({ id: other.id, new_text: "x" });
    await h.ada.say(id, "shorter", { about: mark(item, "- Tea", plan) });
    edits({ id: item.id, new_text: "x" });
    await h.ada.say(id, "this one", { about: { itemId: item.id, baseHash: newest(item), part: "- Tea" } });
    expect(results(id)).toEqual([missing, missing]);
    expect(messages(id).at(-1)?.about).toMatchObject({ from: null, text: "- Tea" });
    expect([await content(id, item), await content(id, other)]).toEqual([plan, plan]);
  });

  it("gives tags in the new passage their meaning back, because the model was shown them without", async () => {
    const id = await h.chat();
    const whole = "one\n<source>a</source>\ntwo";
    const item = await make(id, whole);
    edits({ new_text: "<\\source>b<\\/source>" });
    await h.ada.say(id, "b instead", { about: mark(item, "<source>a</source>", whole) });
    expect(await content(id, item)).toBe("one\n<source>b</source>\ntwo");
  });
});

it("names the fork's own item in a fork, which the fork's model then changes", async () => {
  const id = await h.chat();
  const item = await make(id, plan);
  await h.ada.say(id, "shorter", { about: mark(item, "The budget is 900 euros.", plan) });
  const { id: fork } = await h.ada.call("conversations.fork", { id });
  const [own] = await h.ada.call("panel.list", { conversationId: fork });
  expect(own?.id).not.toBe(item.id);
  expect(messages(fork)[0]?.about?.itemId).toBe(own?.id);
  edits({ new_text: "Free." });
  const [message] = (await h.ada.call("conversations.open", { id: fork })).events.filter((event) => event.kind === "user");
  await h.ada.call("conversations.regenerate", { id: fork, eventId: message?.id as string });
  await h.ada.settled(fork);
  expect(told(h.server.model.requests.at(-1))[0]).toContain(`(item ${own?.id}, version 1)`);
  expect([await content(fork, own as PanelItem), await content(id, item)]).toEqual([plan.replace("The budget is 900 euros.", "Free."), plan]);
});

describe("a passage that the person did not write", () => {
  const give = (id: string, marks: { outside?: boolean; webText?: boolean }) => h.services.panel.create(h.space, id, { type: "markdown", title: "Plan", content: plan, language: "" }, "user", marks);

  it("counts as text from outside from then on", async () => {
    const id = await h.chat();
    const item = give(id, { outside: true });
    h.services.panel.markSeen(h.space, id, item.id, 1);
    // As if the model knew the item already, so that no news of it is told.
    h.brings(id, "panel", { itemId: item.id, version: 1 });
    expect(holdsOutsideText(h.services, h.space, id)).toBe(false);
    await h.ada.say(id, "shorter", { about: mark(item, "- Tea", plan) });
    expect(messages(id)[0]?.about?.outside).toBe(true);
    expect(holdsOutsideText(h.services, h.space, id)).toBe(true);
  });

  it("marks the chat before the request leaves when it can be from the web, and then every MCP server asks", async () => {
    await h.connect("Notes");
    const id = await h.chat();
    const item = give(id, { webText: true });
    h.brings(id, "panel", { itemId: item.id, version: 1 });
    let atRequest: boolean | undefined;
    h.server.model.script = () => { atRequest ??= h.space.conversation(id).webText; return { text: "Fine." }; };
    await h.ada.say(id, "shorter", { about: mark(item, "- Tea", plan) });
    expect(atRequest).toBe(true);
    expect(await h.calls(id, "notes.post", { allow: false })).toHaveLength(1);
  });
});
