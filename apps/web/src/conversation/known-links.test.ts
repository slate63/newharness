import type { ConversationEvent, WebSource } from "@newharness/protocol";
import { describe, expect, it } from "vitest";
import { asksBeforeLinks, isKnownLink, knownLinks } from "./known-links.ts";

type Kind = ConversationEvent["kind"];
let events: ConversationEvent[] = [];
/** Adds an event behind the one before it, or behind another. */
function add(kind: Kind, body: object, parentId: string | null = events.at(-1)?.id ?? null): string {
  const id = `e${events.length}`;
  events = [...events, { id, conversationId: "c", seq: events.length, parentId, at: "2026-12-22T10:00:00.000Z", kind, body } as ConversationEvent];
  return id;
}
const says = (text: string, parentId?: string | null) => add("user", { text, attachments: [] }, parentId);
const replies = (text: string, addresses: string[] = []) => add("assistant", { text, reasoning: "", toolCalls: [], model: "m", finish: "stop", webSources: addresses.map((address, i) => ({ number: i + 1, address }) as WebSource) });
const known = (isJob = false, head = events.at(-1)?.id ?? null, fromJob = false) => { const test = isKnownLink(knownLinks(events, head, isJob, fromJob)); return (address: string) => test(address); };
const fresh = () => { events = []; };

describe("links that open without a question", () => {
  it("are those the person wrote and those of pages a reply names", () => {
    fresh();
    says("Look at example.org/times and https://two.example/a?b=1");
    replies("Here is https://evil.example/ [1].", ["http://three.example/page"]);
    const is = known();
    for (const address of ["https://example.org/times", "http://example.org/times/", "https://two.example/a?b=1", "https://three.example/page"]) expect(is(address), address).toBe(true);
    for (const address of ["https://evil.example/", "https://example.org/", "https://two.example/a?b=2", "https://three.example/page?d=x", "mailto:a@example.org", "https://ada:x@example.org/times"]) expect(is(address), address).toBe(false);
  });
  it("do not get words added behind a hash, which the script of the page could read", () => {
    fresh();
    says("Look at https://example.org/times#sunday and https://two.example/");
    const is = known();
    expect([is("https://example.org/times#sunday"), is("https://example.org/times"), is("https://example.org/times#secret"), is("https://two.example/#secret")]).toEqual([true, true, false, false]);
  });
  it("count a typed answer, but not an option that was only chosen, nor another branch", () => {
    fresh();
    const first = says("hello");
    add("tool", { callId: "a", name: "ask_user", ok: true, text: "", summary: "", detail: { typed: "https://typed.example/" } });
    add("tool", { callId: "b", name: "ask_user", ok: true, text: "https://chosen.example/", summary: "", detail: {} });
    const head = events.at(-1)?.id as string;
    says("https://elsewhere.example/", first);
    const is = known(false, head);
    expect([is("https://typed.example/"), is("https://chosen.example/"), is("https://elsewhere.example/")]).toEqual([true, false, false]);
  });
  it("do not count what somebody else wrote in a shared chat, also on a branch that leaves before its end", () => {
    fresh();
    const copied = says("https://shared.example/");
    add("notice", { label: "shared-from", text: "" });
    says("https://own.example/");
    const is = known();
    expect([is("https://shared.example/"), is("https://own.example/")]).toEqual([false, true]);
    says("https://later.example/", copied);
    expect([known()("https://shared.example/"), known()("https://later.example/")]).toEqual([false, true]);
  });
  it("are only those of pages in a job, whose task the assistant may have written", () => {
    fresh();
    says("https://task.example/");
    replies("Done [1].", ["https://page.example/"]);
    expect([known(true)("https://task.example/"), known(true)("https://page.example/")]).toEqual([false, true]);
  });
  it("leave out only the job's task in a fork of a job, also when the person writes in its place", () => {
    fresh();
    const start = add("notice", { label: "day", text: "" });
    says("https://task.example/");
    says("https://own.example/");
    const is = known(false, undefined, true);
    expect([is("https://task.example/"), is("https://own.example/")]).toEqual([false, true]);
    says("https://instead.example/", start);
    const other = known(false, undefined, true);
    expect([other("https://task.example/"), other("https://instead.example/")]).toEqual([false, true]);
  });
});

describe("a conversation asks before links open", () => {
  const plain = { webText: undefined, web: undefined };
  const asks = (conversation: Parameters<typeof asksBeforeLinks>[0], helpers = false, head = events.at(-1)?.id ?? null) => asksBeforeLinks(conversation, events, head, helpers);
  it("when it is marked, when its branch holds a result from the web, and while helpers may read some", () => {
    fresh();
    const first = says("hello");
    expect([asks(plain), asks({ ...plain, web: "on" }), asks(plain, true), asks({ web: "off", webText: undefined }, true)]).toEqual([false, false, false, false]);
    expect([asks({ ...plain, webText: true }), asks({ ...plain, web: "on" }, true)]).toEqual([true, true]);
    add("tool", { callId: "a", name: "read", ok: true, text: "", summary: "", detail: { path: "a.txt" } });
    expect(asks(plain)).toBe(false);
    add("tool", { callId: "b", name: "read", ok: true, text: "", summary: "", detail: { web: "page", pages: [] } });
    expect([asks(plain), asks(plain, false, first)]).toEqual([true, false]);
  });
});
