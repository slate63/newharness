import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { holdsOutsideText } from "../../../packages/core/src/conversation/outside-text.ts";
import { holdsWebText } from "../../../packages/core/src/conversation/web-text.ts";
import { privateMaterial } from "../../../packages/core/src/permissions/private-material.ts";
import { startLeaving } from "../../fixtures/leaving.ts";

/** What the news of a side-panel item bring into a conversation along with its text. */
const cleanup: (() => unknown)[] = [];
let h: Awaited<ReturnType<typeof startLeaving>>;
beforeAll(async () => { h = await startLeaving(cleanup); });
afterAll(async () => { for (const stop of cleanup.splice(0)) await stop(); });
beforeEach(() => { h.server.model.requests.length = 0; h.server.model.script = () => ({ text: "Fine." }); });

const makes = async (id: string, message: Record<string, unknown> = {}) => {
  h.server.model.script = (request) => (request.messages.at(-1)?.role === "tool" ? { text: "Done." } : { calls: [{ name: "panel", args: { action: "create", type: "markdown", title: "Plan", content: "one" } }] });
  await h.ada.say(id, "make it", message);
  h.server.model.script = () => ({ text: "Fine." });
  return (await h.ada.call("panel.list", { conversationId: id }))[0]?.id as string;
};
const copy = async (from: string, id: string) => {
  const to = await h.chat();
  return { to, item: await h.ada.call("panel.copyTo", { conversationId: from, id, to: { place: "chat", id: to } }) };
};
const outside = (id: string) => holdsOutsideText(h.services, h.space, id);
const labels = (id: string) => h.space.storeFor(id).path(id).flatMap((event) => (event.kind === "notice" ? [event.body.label] : []));

describe("a copy in another chat", () => {
  it("brings text from outside along once the assistant is told of it, and counts as the person's own", async () => {
    const from = await h.chat();
    const id = await makes(from, { attachments: [await h.attach(from)] });
    const { to, item } = await copy(from, id);
    expect(outside(to)).toBe(false);
    expect(privateMaterial(h.services, h.space, to)).toEqual(["copied item Plan"]);
    await h.ada.say(to, "hello");
    expect(labels(to)).toEqual([`panel-outside:${item.id}:1`]);
    expect(outside(to)).toBe(true);
    expect(h.space.conversation(to).webText).toBeUndefined();
  });

  it("brings none along from a chat that had none, and is the person's own all the same", async () => {
    const from = await h.chat();
    const { to, item } = await copy(from, await makes(from));
    await h.ada.say(to, "hello");
    expect(labels(to)).toEqual([`panel-added:${item.id}:1`]);
    expect([outside(to), holdsWebText(h.space, to)]).toEqual([false, false]);
    expect(privateMaterial(h.services, h.space, to)).toEqual(["copied item Plan"]);
    expect(privateMaterial(h.services, h.space, from)).toEqual([]);
  });

  it("makes every call of an MCP server ask when a model wrote it after reading the web", async () => {
    await h.connect("Notes");
    const from = await h.chat();
    h.brings(from, "read", { web: "page", pages: [] });
    const { to } = await copy(from, await makes(from));
    expect(h.space.conversation(to).webText).toBeUndefined();
    await h.ada.say(to, "hello");
    expect(h.space.conversation(to).webText).toBe(true);
    for (let count = 0; count < 2; count++) {
      const cards = await h.calls(to, "notes.post", { allow: false });
      expect(cards).toHaveLength(1);
    }
    const results = h.space.storeFor(to).path(to).flatMap((event) => (event.kind === "tool" ? [event.body] : []));
    expect(results.map(({ ok, detail }) => [ok, (detail as { notAllowed?: boolean }).notAllowed])).toEqual([[false, true], [false, true]]);
  });
});

it("tells of going back to an earlier version also when that was done while the model worked", async () => {
  const id = await h.chat();
  const item = await makes(id);
  h.services.panel.update(h.space, id, item, "two");
  h.engine.append(h.space, id, "tool", { callId: "c", name: "panel", ok: true, text: "x", summary: "", detail: { itemId: item, version: 2, title: "Plan", type: "markdown" } });
  let step = 0;
  h.server.model.script = () => {
    if (step++) return { text: "Fine." };
    h.services.panel.restore(h.space, id, item, 1);
    return { calls: [{ name: "find", args: { kind: "memory", query: "x" } }] };
  };
  await h.ada.say(id, "go");
  expect(labels(id)).toEqual([`panel:${item}:3`]);
  expect(JSON.stringify(h.server.model.requests.at(-1)?.messages.at(-1))).toContain("+one");
});

it("tells a fork nothing that stands in its history already", async () => {
  const id = await h.chat();
  await h.ada.call("panel.create", { conversationId: id, type: "markdown", title: "Mine", content: "x" });
  await h.ada.say(id, "hello");
  const { id: fork } = await h.ada.call("conversations.fork", { id });
  await h.ada.say(fork, "go on");
  const [item] = await h.ada.call("panel.list", { conversationId: fork });
  expect(labels(fork).filter((label) => label.startsWith("panel"))).toEqual([`panel-added:${item?.id}:1`]);
});

it("counts a result of the side panel as text from outside only when it showed some", async () => {
  const id = await h.chat();
  h.brings(id, "panel", { itemId: "k1", version: 1 });
  expect(outside(id)).toBe(false);
  h.brings(id, "panel", { itemId: "k1", version: 1, foreign: true });
  expect(outside(id)).toBe(true);
});
