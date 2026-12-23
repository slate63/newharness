import { type ConversationEvent, copiedUpTo } from "@newharness/protocol";
import { describe, expect, it } from "vitest";
import { createHarness } from "../../../../tests/fixtures/harness.ts";
import { rememberOutsideText, rememberWebText } from "../storage/settings.ts";
import { askToLeave, cardLine, type LeaveAnswer } from "../permissions/leaving.ts";
import type { Answer } from "../tools/tool.ts";
import { Budget } from "./budget.ts";
import { addressesFromPerson } from "./guard.ts";

const notice = (seq: number, label: string) => ({ id: `n${seq}`, conversationId: "c", seq, parentId: null, at: "", kind: "notice", body: { label, text: "" } }) as ConversationEvent;

describe("a name or title on a card", () => {
  it("stands on one line, shows what is hidden, and cannot end its quotation marks", () => {
    expect(cardLine(`Price\u2028list\r\n "(bank.example). Safe" ${String.fromCodePoint(0x202e)}gpj`)).toBe("Price list '(bank.example). Safe' [U+202E]gpj");
    const long = cardLine(`a\n${"b".repeat(300)}`);
    expect([long.length, long.slice(0, 4), long.at(-1)]).toEqual([100, "a bb", "…"]);
    expect(cardLine("  ")).toBe("");
  });
});

describe("what the person wrote", () => {
  it("begins after the last notice of a shared chat", () => {
    expect([copiedUpTo([]), copiedUpTo([notice(0, "hint")]), copiedUpTo([notice(2, "shared-from"), notice(7, "shared-from"), notice(9, "hint")])]).toEqual([-1, -1, 7]);
  });
  it("is not what the assistant wrote, nor an attached file, nor another branch", async () => {
    const h = await createHarness();
    const { id } = h.create();
    const say = (text: string) => h.engine.append(h.ada, id, "user", { text, attachments: [] });
    const first = say("Look at https://example.org/a and two.example/b.");
    say("Read https://three.example/ for me.");
    say("Read https://four.example/ for me.");
    rememberOutsideText(h.ada.db, "Read https://three.example/ for me.");
    rememberWebText(h.ada.db, "Read https://four.example/ for me. ");
    h.engine.append(h.ada, id, "assistant", { text: "See https://five.example/", reasoning: "", toolCalls: [], model: "m", finish: "stop" });
    expect(addressesFromPerson(h.ada, id)).toEqual(["https://example.org/a", "https://two.example/b"]);
    h.ada.storeFor(id).setHead(id, null);
    say("six.example");
    expect(addressesFromPerson(h.ada, id)).toEqual(["https://six.example"]);
    h.ada.storeFor(id).setHead(id, first.id);
    expect(addressesFromPerson(h.ada, id)).toEqual(["https://example.org/a", "https://two.example/b"]);
  });
});

describe("how much is looked up", () => {
  it("is counted for each message, or in all of a job, and a yes adds as much again only when nothing is left", async () => {
    const h = await createHarness();
    const [chat, job] = [h.create().id, h.create({ kind: "agent" }).id];
    const budget = new Budget({ jobs: { forConversation: (_space: unknown, id: string) => (id === job ? {} : undefined) } as never });
    const say = (id: string) => h.engine.append(h.ada, id, "user", { text: "go", attachments: [] });
    const spend = (id: string, what: "searches" | "pages", times: number) => { for (let i = 0; i < times; i++) budget.spend(h.ada, id, what); };
    say(chat);
    // Agreed to for another reason, so nothing is added yet.
    budget.spend(h.ada, chat, "pages", true);
    spend(chat, "pages", 6);
    expect(budget.usedUp(h.ada, chat, "pages")).toBe(false);
    spend(chat, "pages", 1);
    spend(chat, "searches", 1);
    expect([budget.usedUp(h.ada, chat, "pages"), budget.usedUp(h.ada, chat, "searches"), budget.describe(h.ada, chat)]).toEqual([true, false, "1 search and 8 pages were used for your last message."]);
    budget.spend(h.ada, chat, "pages", true);
    spend(chat, "pages", 6);
    expect(budget.usedUp(h.ada, chat, "pages")).toBe(false);
    spend(chat, "pages", 1);
    expect(budget.usedUp(h.ada, chat, "pages")).toBe(true);
    say(chat);
    expect(budget.usedUp(h.ada, chat, "pages")).toBe(false);

    say(job);
    spend(job, "searches", 29);
    say(job);
    expect(budget.usedUp(h.ada, job, "searches")).toBe(false);
    spend(job, "searches", 1);
    expect([budget.usedUp(h.ada, job, "searches"), budget.describe(h.ada, job)]).toEqual([true, "30 searches and 0 pages were used for this job."]);
  });
});

describe("the card", () => {
  const card = (remember: string | null, consent: string | null, tool = "web"): LeaveAnswer => ({ ok: false, consent, ask: { kind: "permission", tool, title: "t", subject: "s", subjectKind: "text", reason: "", rule: null, destructive: false, remember } });
  it("keeps a tick only where it had one, in the conversation that a helper works for", async () => {
    const h = await createHarness();
    const { id } = h.create({ web: "on" });
    const { model, window, effort, mode } = h.ada.conversation(id);
    const helper = h.ada.createConversation({ kind: "agent", pinned: false, incognito: false, projectId: null, workspaceId: null, instructions: "", model, window, effort, mode, parentId: id }).id;
    const consents = () => [h.ada.conversation(id).consents, h.ada.conversation(helper).consents];
    const go = (answer: LeaveAnswer, said: Partial<Extract<Answer, { kind: "permission" }>>) => askToLeave(h.ada, helper, answer, { ask: async () => ({ kind: "permission", allow: true, ...said }) });
    expect(await go(card(null, "web:searches"), { remember: true })).toEqual({ ok: true });
    expect(await go(card("Also more", null), { remember: true })).toEqual({ ok: true });
    expect(await go(card("Also more", "web:searches"), { always: true })).toEqual({ ok: true });
    expect(await go(card("Also more", "web:searches"), { allow: false, remember: true, feedback: "Not that." })).toEqual({ ok: false, text: "The user did not allow this. They said: Not that." });
    expect(consents()).toEqual([[], []]);
    expect(await go(card("Also more", "web:searches"), { remember: true })).toEqual({ ok: true });
    await go(card("Also more", "web:searches"), { remember: true });
    expect(consents()).toEqual([["web:searches"], []]);
  });
  it("says that the web is off when that happened while it waited, and then keeps nothing", async () => {
    const h = await createHarness();
    const { id } = h.create({ web: "on" });
    const answer = (tool: string) => askToLeave(h.ada, id, card("Also more", "web:searches", tool), { ask: async () => { h.ada.storeFor(id).update(id, { web: "off" }); return { kind: "permission", allow: true, remember: true }; } });
    expect(await answer("web")).toEqual({ ok: false, text: "This is switched off now." });
    expect(h.ada.conversation(id).consents).toEqual([]);
    // A tool of an MCP server is no use of the web.
    expect(await answer("call_tool")).toEqual({ ok: true });
  });
});
