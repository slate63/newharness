/**
 * A real server or core with its database.
 * @module-tag slow
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { blockCall } from "../../../packages/core/src/conversation/render.ts";
import { spokenNotice } from "../../../packages/core/src/conversation/spoken.ts";
import { helperBrief, type Helper } from "../../../packages/core/src/helpers/kinds.ts";
import { UserSpaces } from "../../../packages/core/src/users/space.ts";
import { defineTool } from "../../../packages/core/src/tools/tool.ts";
import type { Script } from "../../fixtures/fake-model.ts";
import { createHarness } from "../../fixtures/harness.ts";

const lookup = defineTool({
  name: "lookup", description: "Looks something up.", kinds: ["chat", "agent"], parameters: z.object({ n: z.number(), size: z.number().optional() }),
  run: async ({ n, size }) => ({ text: `record ${n} ${"x".repeat(size ?? 10)} end`, summary: `looked up ${n}` }),
});
const withLookup = { tools: () => [lookup] };
const texts = (request: { messages: { content: unknown }[] }) => request.messages.map((m) => m.content);

describe("the turn loop", () => {
  it("streams a reply, keeps it, and gives the conversation its events", async () => {
    const h = await createHarness(() => ({ text: "Hello there, Ada.", reasoning: "thinking" }));
    const { id } = h.create();
    await h.say(id, "Hi");
    expect(h.reply(id)?.body).toMatchObject({ text: "Hello there, Ada.", reasoning: "thinking", finish: "stop" });
    expect(h.pushed.filter((e) => e.type === "conversation.delta" && e.part === "text").length).toBeGreaterThan(1);
    expect(h.engine.view(h.ada, id)).toMatchObject({ partial: null, conversation: { activity: "idle" } });
  });

  it("runs tools until the model is done, and never rewrites what it already sent", async () => {
    const h = await createHarness((_r, i) => (i < 3 ? { calls: [{ name: "lookup", args: { n: i } }] } : { text: "Done." }), withLookup);
    const { id } = h.create();
    await h.say(id, "Look things up");
    h.model.script = () => ({ text: "Again." });
    await h.say(id, "More");
    const { requests } = h.model;
    expect(requests).toHaveLength(5);
    for (let i = 1; i < requests.length; i++) {
      const before = requests[i - 1];
      expect(requests[i]?.messages.slice(0, before?.messages.length)).toEqual(before?.messages);
      expect(requests[i]?.tools).toEqual(before?.tools);
    }
    expect(h.reply(id)?.body).toMatchObject({ text: "Again.", usage: { cachedTokens: expect.any(Number) } });
  });

  it("asks for a short answer without reasoning to what was said aloud, and changes nothing else", async () => {
    const h = await createHarness();
    const { id } = h.create({ effort: "high" });
    await h.say(id, "typed");
    await (await h.engine.send(h.ada, id, { text: "said", attachments: [] }, { notices: [spokenNotice] })).finished;
    await h.say(id, "typed again");
    const { requests } = h.model;
    expect(requests.map((request) => [request.chat_template_kwargs?.enable_thinking, request.reasoning_effort])).toEqual([[true, "high"], [false, undefined], [true, "high"]]);
    expect(texts(requests[1] as never).slice(1)).toEqual(["typed", "Hello.", `said\n\n<notice>${spokenNotice.text}</notice>`]);
    for (const [i, before] of requests.slice(0, -1).entries()) expect(requests[i + 1]?.messages.slice(0, before.messages.length)).toEqual(before.messages);
    expect(h.ada.conversation(id).effort).toBe("high");
    expect(h.ada.conversations.path(id).filter((event) => event.kind === "prefix")).toHaveLength(1);
  });

  it("writes down how long a reply waited for the model, read and wrote, also when it was stopped", async () => {
    const h = await createHarness(() => ({ text: "A few words that come one after the other.", delayMs: 30 }));
    const [first, second, third] = [h.create(), h.create(), h.create()];
    const timesOf = (id: string) => h.reply(id)?.body.times;
    await Promise.all([h.say(first.id, "Hi"), h.say(second.id, "Hi too")]);
    expect(timesOf(first.id)).toEqual({ waitedMs: expect.any(Number), firstMs: expect.any(Number), writeMs: expect.any(Number) });
    expect(timesOf(first.id)?.firstMs).toBeGreaterThanOrEqual(25);
    expect(timesOf(first.id)?.writeMs).toBeGreaterThanOrEqual(75);
    // One request at a time: the second one waited until the first was over.
    expect(timesOf(second.id)?.waitedMs).toBeGreaterThanOrEqual(100);

    h.model.script = () => ({ text: "far too long ".repeat(200), delayMs: 20 });
    const said = h.say(third.id, "Go on for ever");
    await expect.poll(() => h.engine.view(h.ada, third.id).partial?.text).toBeTruthy();
    await h.engine.stop(third.id);
    await said;
    expect(h.reply(third.id)?.body).toMatchObject({ finish: "stopped", times: { waitedMs: expect.any(Number), firstMs: expect.any(Number), writeMs: expect.any(Number) } });
    expect(h.reply(third.id)?.body.usage).toBeUndefined();
  });

  it("repairs near-miss calls and explains bad ones to the model", async () => {
    const h = await createHarness((_r, i) => [{ calls: [{ name: "LookUp", args: '{"n":"4"' }] }, { calls: [{ name: "lookup", args: {} }] }, { text: "ok" }][i] ?? {}, withLookup);
    const { id } = h.create();
    await h.say(id, "go");
    const results = h.ada.conversations.path(id).filter((e) => e.kind === "tool");
    expect(results.map((e) => e.body.ok)).toEqual([true, false]);
    expect(results[1]?.body.text).toMatch(/Invalid arguments for lookup.*n/);
  });

  it("never sends a malformed call back, which would make the backend refuse everything after it", async () => {
    const h = await createHarness((_r, i) => [{ calls: [{ name: "lookup", args: '{"n": "Os' }] }, { calls: [{ name: "lookup", args: "[1]" }] }, { text: "ok" }][i] ?? {}, withLookup);
    const { id } = h.create();
    await h.say(id, "go");
    const sent = h.model.requests.at(-1)?.messages.flatMap((m) => (m.role === "assistant" ? (m.tool_calls ?? []) : [])) ?? [];
    expect(sent.map((call) => call.function.arguments)).toEqual(["{}", "{}"]);
    expect(h.reply(id)?.body.text).toBe("ok");
  });
  it("falls back to shell commands as plain text after three failed calls, keeping the history", async () => {
    const ran: string[] = [];
    const run = defineTool({ name: "run", description: "", kinds: ["chat"], parameters: z.object({ command: z.string() }), run: async ({ command }) => { ran.push(command); return { text: "file.txt", summary: "ran" }; } });
    const h = await createHarness((r, i) => {
      if (i < 3) return { calls: [{ name: "rnu_it", args: "{{" }] };
      if (!JSON.stringify(r.messages).includes("file.txt")) return { text: "Let me look.\n\n```sh\nls -la\n```" };
      return { text: "There is one file." };
    }, { tools: () => [run] });
    const { id } = h.create();
    await h.say(id, "What files are here?");
    expect(ran).toEqual(["ls -la"]);
    expect(h.reply(id)?.body.text).toBe("There is one file.");
    const last = h.model.requests.at(-1);
    expect(last?.tools).toBeUndefined();
    expect(String(last?.messages[0]?.content)).toContain("fenced block marked sh");
    expect(JSON.stringify(last?.messages)).toContain("What files are here?");
    expect(h.ada.conversations.path(id).findLast((e) => e.kind === "prefix")?.body).toMatchObject({ reason: "fallback", protocol: "shell" });
  });

  it("lets a helper with files of its own write them as a block, because its commands cannot make them", async () => {
    const calls: string[] = [];
    const run = defineTool({ name: "run", description: "", kinds: ["agent"], parameters: z.object({ command: z.string() }), run: async ({ command }) => { calls.push(command); return { text: "ran", summary: "ran" }; } });
    const write = defineTool({ name: "write", description: "", kinds: ["agent"], parameters: z.object({ path: z.string(), content: z.string() }), run: async ({ path, content }) => { calls.push(`${path}: ${content}`); return { text: "written", summary: "written" }; } });
    const system = async (helper: Helper | null) => {
      calls.length = 0;
      const h = await createHarness((_r, i) => (i < 3 ? { calls: [{ name: "rnu_it", args: "{{" }] } : [{ text: "Making it.\n\n```write src/new.ts\nexport const a = 1;\n```" }, { text: "```sh\ncat src/new.ts\n```" }][i - 3] ?? { text: "Made." }), {
        tools: () => [run, write], prefixParts: async () => (helper ? [{ name: "Helper", text: helperBrief(helper, true) }] : []),
      });
      const { id } = h.create({ kind: "agent", helper });
      await h.say(id, "Make it");
      return String(h.model.requests.at(-1)?.messages[0]?.content);
    };
    const limited = await system({ kind: "builder", files: ["src/new.ts"], taskId: "t" });
    expect(calls).toEqual(["src/new.ts: export const a = 1;\n", "cat src/new.ts"]);
    expect(limited).toContain("block marked write");
    expect(limited).not.toMatch(/heredoc|use edit/);
    // Everyone else keeps to commands: such a block is only text there.
    expect(await system(null)).toContain("heredoc");
    expect(calls).toEqual([]);
    expect(await system({ kind: "builder", files: null, taskId: "t" })).toContain("heredoc");
    expect(await system({ kind: "checker", files: null, taskId: "t" })).not.toMatch(/heredoc|marked write/);
    expect(calls).toEqual([]);
  });
  it("reads one block from a plain-text reply, and never a command from inside a file", () => {
    const write = (path: string, content: string) => ({ name: "write", args: { path, content } });
    expect(blockCall("````write a b.md\r\n```sh\nrm -rf x\n```\n````\nDone.", true)).toEqual(write("a b.md", "```sh\nrm -rf x\n```\n"));
    expect(blockCall("```write empty\n```", true)).toEqual(write("empty", ""));
    expect(blockCall("```sh\nls\n```\n```write a\nx\n```", true)).toEqual({ name: "run", args: { command: "ls" } });
    expect(blockCall("````write a.md\n```sh\nrm -rf x\n```\ncut off", true)).toBeUndefined();
    expect(blockCall("```write a\nx\n```", false)).toBeUndefined();
    expect(blockCall("Nothing to run.", true)).toBeUndefined();
  });

  it("gives up after three bad calls, after calls written as text, and refuses a repeated call", async () => {
    const bad = await createHarness(() => ({ calls: [{ name: "nothing", args: {} }] }), withLookup);
    const first = bad.create();
    await bad.say(first.id, "go");
    expect(bad.model.requests).toHaveLength(3);
    expect(bad.reply(first.id)?.body.problem).toMatch(/valid tool call/);

    const text = await createHarness((_r, i) => (i === 0 ? { text: "<tool_call>{}</tool_call>" } : { text: "Sorry, here it is." }), withLookup);
    const second = text.create();
    await text.say(second.id, "go");
    expect(text.reply(second.id)?.body.text).toBe("Sorry, here it is.");

    const same = await createHarness((_r, i) => (i < 4 ? { calls: [{ name: "lookup", args: { n: 1 } }] } : { text: "fine" }), withLookup);
    const third = same.create();
    await same.say(third.id, "go");
    expect(same.ada.conversations.path(third.id).filter((e) => e.kind === "tool").map((e) => e.body.ok)).toEqual([true, true, true, false]);
  });

  it("caps long results and saves the whole text", async () => {
    const h = await createHarness((_r, i) => (i === 0 ? { calls: [{ name: "lookup", args: { n: 1, size: 50_000 } }] } : { text: "ok" }), withLookup);
    const { id } = h.create();
    await h.say(id, "go");
    const result = h.ada.conversations.path(id).find((e) => e.kind === "tool");
    expect(result?.body.text.length).toBeLessThan(8000);
    expect(result?.body.text).toMatch(/end$/);
    expect(readFileSync(result?.body.spill as string, "utf8").length).toBeGreaterThan(50_000);
  });

  it("waits for the user's answer, and shows the question to a browser that opens later", async () => {
    const h = await createHarness((_r, i) => (i === 0 ? { calls: [{ name: "ask_user", args: { question: "Red or blue?", options: ["red", "blue"] } }] } : { text: "Blue it is." }));
    const { id } = h.create();
    const { finished } = await h.engine.send(h.ada, id, { text: "choose", attachments: [] });
    await expect.poll(() => h.engine.view(h.ada, id).pending.length).toBe(1);
    const view = h.engine.view(h.ada, id);
    expect(view.conversation.activity).toBe("waiting");
    expect(() => h.engine.answer(h.ada, id, view.pending[0]?.id as string, { kind: "permission", allow: true })).toThrow();
    h.engine.answer(h.ada, id, view.pending[0]?.id as string, { kind: "question", text: "blue" });
    await finished;
    expect(JSON.stringify(texts(h.model.requests[1] as never))).toContain("The user answered: blue");
  });
});

describe("when things go wrong", () => {
  it("keeps the partial reply when the backend dies, and retries as a branch", async () => {
    const h = await createHarness(() => ({ text: "This is a longer reply that dies.", dieAfter: 2 }));
    const { id } = h.create();
    const event = await h.say(id, "go");
    expect(h.reply(id)?.body).toMatchObject({ finish: "failed", text: "This is a longer reply t", problem: expect.stringContaining("retry") });
    h.model.script = () => ({ text: "Better." });
    await h.engine.regenerate(h.ada, id, event.id);
    await expect.poll(() => h.reply(id)?.body.text).toBe("Better.");
    expect(h.ada.conversations.events(id).filter((e) => e.kind === "assistant")).toHaveLength(2);
    expect(texts(h.model.requests[1] as never)).toEqual(texts(h.model.requests[0] as never));
  });
  it("keeps asking a busy model until it answers, and shows that it waits", async () => {
    const busy = [{ status: 503, message: "queued" }, { status: 429, message: "Too many tokens per minute", retryAfter: 0 }];
    const h = await createHarness((_r, i) => { const error = busy[i]; return error ? { error } : { text: "Here at last." }; });
    const { id } = h.create();
    const { finished } = await h.engine.send(h.ada, id, { text: "go", attachments: [] });
    await expect.poll(() => h.model.requests.length === 1 && h.engine.view(h.ada, id).conversation.activity).toBe("queued");
    await finished;
    expect(h.model.requests).toHaveLength(3);
    expect(texts(h.model.requests[2] as never)).toEqual(texts(h.model.requests[0] as never));
    expect(h.ada.conversations.events(id).filter((e) => e.kind === "assistant")).toMatchObject([{ body: { text: "Here at last.", finish: "stop" } }]);
  });
  it("stops waiting for a busy model when told to, and does not wait when that cannot help", async () => {
    const h = await createHarness(() => ({ error: { status: 429, message: "queued", retryAfter: 60 } }));
    const { id } = h.create();
    await h.engine.send(h.ada, id, { text: "go", attachments: [] });
    await expect.poll(() => h.model.requests.length === 1 && h.engine.view(h.ada, id).conversation.activity).toBe("queued");
    await h.engine.stop(id);
    expect(h.reply(id)?.body.finish).toBe("stopped");
    h.model.script = () => ({ error: { status: 429, message: "No credit left", code: "insufficient_quota" } });
    await h.say(id, "again");
    expect(h.reply(id)?.body).toMatchObject({ finish: "failed", problem: expect.stringContaining("No credit left") });
    expect(h.model.requests).toHaveLength(2);
  });
  it("stops mid-reply and mid-tool, leaving a history that can go on", async () => {
    let started = false;
    const slow = defineTool({ name: "slow", description: "", kinds: ["chat"], parameters: z.object({}), run: (_a, { signal }) => { started = true; return new Promise((_r, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))); } });
    const h = await createHarness((_r, i) => (i === 0 ? { calls: [{ name: "slow", args: {} }] } : { text: "word ".repeat(50), delayMs: 20 }), { tools: () => [slow] });
    const { id } = h.create();
    await h.engine.send(h.ada, id, { text: "go", attachments: [] });
    await expect.poll(() => started).toBe(true);
    await h.engine.stop(id);
    expect(h.ada.conversations.path(id).at(-1)).toMatchObject({ kind: "tool", body: { ok: false } });
    await h.engine.send(h.ada, id, { text: "again", attachments: [] });
    await expect.poll(() => h.engine.view(h.ada, id).partial?.text.length ?? 0).toBeGreaterThan(10);
    await h.engine.stop(id);
    expect(h.reply(id)?.body).toMatchObject({ finish: "stopped" });
    expect(h.engine.isRunning(id)).toBe(false);
  });
  it("picks up after a restart from what was recorded", async () => {
    const h = await createHarness((_r, i) => (i === 0 ? { calls: [{ name: "ask_user", args: { question: "?" } }] } : { text: "ok" }));
    const { id } = h.create();
    await h.engine.send(h.ada, id, { text: "go", attachments: [] });
    await expect.poll(() => h.engine.view(h.ada, id).pending.length).toBe(1);
    // A second core on the same files stands in for the restarted server.
    const reopened = new UserSpaces(h.dir, h.tables).get("ada");
    expect(h.engine.needsWork(reopened, id)).toBe(true);
    await h.engine.stop(id);
  });
  it("ends a summary someone asked for when it is stopped, and says so to that person only", async () => {
    const h = await createHarness();
    const { id } = h.create();
    await h.say(id, "one");
    for (const work of [() => h.engine.compactNow(h.ada, id), () => h.engine.summarise(h.ada, id)]) {
      h.model.script = () => ({ text: "word ".repeat(50), delayMs: 20 });
      const asked = h.model.requests.length;
      const ended = work().catch((error: unknown) => error);
      await expect.poll(() => h.model.requests.length).toBeGreaterThan(asked);
      await expect(h.engine.stopAll("ada")).resolves.toBeUndefined();
      // Whoever stops it may delete the conversation next, so nothing may still be at work.
      expect(h.engine.isRunning(id)).toBe(false);
      expect(await ended).toMatchObject({ code: "conflict", message: expect.stringMatching(/^Stopped/) });
      h.model.script = () => ({ error: { status: 500, message: "gone" } });
      await expect(work()).rejects.toMatchObject({ code: "unavailable", message: expect.stringContaining("gone") });
    }
  });
  it("says what went wrong when no model is left for the plain-text protocol", async () => {
    const run = defineTool({ name: "run", description: "", kinds: ["chat"], parameters: z.object({ command: z.string() }), run: async () => ({ text: "", summary: "" }) });
    const h = await createHarness((_r, i) => { if (i === 2) h.connections.save("ada", "shared", { id: h.connection.id, name: "Fake", kind: "llamacpp", address: "http://fake:1", enabled: false }); return { calls: [{ name: "nothing", args: {} }] }; }, { tools: () => [run] });
    const { id } = h.create();
    await h.say(id, "go");
    expect(h.reply(id)?.body).toMatchObject({ finish: "failed", problem: expect.not.stringMatching(/inside the server/) });
  });
  it("gives every call a result when the server itself fails during a tool", async () => {
    let fail = false;
    const h = await createHarness((_r, i) => { fail = i === 0; return i === 0 ? { calls: [{ name: "lookup", args: { n: 1 } }, { name: "lookup", args: { n: 2 } }] } : { text: "ok" }; }, {
      tools: () => { if (fail) throw new Error("A part of the server broke."); return [lookup]; },
    });
    const { id } = h.create();
    await h.say(id, "go");
    expect(h.reply(id)?.body).toMatchObject({ finish: "failed", problem: expect.stringMatching(/inside the server/) });
    fail = false;
    await h.say(id, "again");
    expect(h.model.requests.at(-1)?.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool", "tool", "user"]);
  });
  it.each([
    ["compacted", async (h: Awaited<ReturnType<typeof createHarness>>, id: string) => h.engine.compactNow(h.ada, id)],
    ["summarised", async (h: Awaited<ReturnType<typeof createHarness>>, id: string) => { await h.engine.summarise(h.ada, id); }],
  ])("closes the calls a crash left open before the conversation is %s", async (_how, work) => {
    const h = await createHarness();
    const { id } = h.create();
    await h.say(id, "one");
    h.engine.append(h.ada, id, "user", { text: "two", attachments: [] });
    h.engine.append(h.ada, id, "assistant", { text: "", reasoning: "", model: "fake-model", finish: "tools", toolCalls: ["a", "b"].map((call) => ({ id: call, name: "lookup", arguments: "{}" })) });
    h.engine.append(h.ada, id, "tool", { callId: "a", name: "lookup", ok: true, text: "found", summary: "" });
    h.engine.append(h.ada, id, "notice", { label: "mode", text: "Something changed." });
    await work(h, id);
    expect(h.model.requests.at(-1)?.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user", "assistant", "tool", "tool", "user"]);
    await h.say(id, "three");
    const sent = h.model.requests.at(-1)?.messages ?? [];
    const open = new Set<string>();
    for (const m of sent) { if (m.role === "assistant") for (const call of m.tool_calls ?? []) open.add(call.id); if (m.role === "tool") expect(open.delete(m.tool_call_id)).toBe(true); }
    expect(open.size).toBe(0);
  });
  it("refuses a second message while working, without losing the first", async () => {
    const h = await createHarness(() => ({ text: "slow reply here", delayMs: 20 }));
    const { id } = h.create();
    const [a, b] = await Promise.allSettled([h.engine.send(h.ada, id, { text: "one", attachments: [] }), h.engine.send(h.ada, id, { text: "two", attachments: [] })]);
    expect([a.status, b.status]).toEqual(["fulfilled", "rejected"]);
    if (a.status === "fulfilled") await a.value.finished;
    expect(h.ada.conversations.events(id).filter((e) => e.kind === "user")).toHaveLength(1);
  });
});

describe("the window", () => {
  it("collapses old results once past 60%, keeping the five newest", async () => {
    const h = await createHarness((_r, i) => (i < 24 ? { calls: [{ name: "lookup", args: { n: i, size: 5000 } }] } : { text: "done" }), withLookup);
    const { id } = h.create();
    await h.say(id, "go");
    const trims = h.ada.conversations.path(id).filter((e) => e.kind === "trim");
    expect(trims.length).toBeGreaterThan(0);
    const last = h.model.requests.at(-1)?.messages.filter((m) => m.role === "tool") ?? [];
    expect(last.slice(-5).every((m) => String(m.content).startsWith("record"))).toBe(true);
    expect(String(last[0]?.content)).toBe("[Earlier lookup result, collapsed: looked up 0]");
  });
  it("summarises past 80% and carries on with the newest message intact", async () => {
    const h = await createHarness((r) => (JSON.stringify(r.messages.at(-1)).includes("about to be shortened") ? { text: "Goal: remember the number 7." } : { text: "word ".repeat(3000) }));
    const { id } = h.create();
    for (let i = 0; i < 12; i++) await h.say(id, `message ${i} ${"y".repeat(400)}`);
    const path = h.ada.conversations.path(id);
    const compactions = path.filter((e) => e.kind === "prefix" && e.body.reason === "compaction");
    expect(compactions.length).toBeGreaterThan(0);
    expect(h.reply(id)?.body.finish).toBe("stop");
    const after = h.model.requests.find((r, i) => i > 0 && JSON.stringify(r.messages[1]).includes("remember the number 7"));
    expect(JSON.stringify(after?.messages[1])).toMatch(/message \d+/);
    const use = h.engine.contextUse(h.ada, id);
    expect(use.used).toBeLessThan(use.window);
  });
  const summariser = (seen: string[]): Parameters<typeof createHarness>[0] => (r) => {
    const last = JSON.stringify(r.messages.at(-1));
    if (!last.includes("about to be shortened")) return { text: "word ".repeat(3000) };
    seen.push(last);
    return { text: "Goal: go on." };
  };
  const compacted = (h: Awaited<ReturnType<typeof createHarness>>, id: string) => h.ada.conversations.path(id).filter((e) => e.kind === "prefix" && e.body.reason === "compaction").length;
  it("summarises at the share the person chose, and says so while it does", async () => {
    const h = await createHarness(summariser([]));
    h.ada.updateSettings({ compaction: { automatic: true, at: 0.5 } });
    const { id } = h.create();
    let most = 0;
    for (let i = 0; i < 6; i++) { await h.say(id, `message ${i}`); const { used, window } = h.engine.contextUse(h.ada, id); most = Math.max(most, used / window); }
    expect(compacted(h, id)).toBeGreaterThan(0);
    expect(most).toBeLessThan(0.75);
    const states = h.pushed.flatMap((event) => (event.type === "conversation.context" ? [event.context.compacting] : []));
    expect(states).toContain(true);
    expect(states.at(-1)).toBe(false);
  });
  it("never summarises by itself when that is off, refuses before the backend would cut, and keeps what is asked for", async () => {
    const seen: string[] = [];
    const h = await createHarness(summariser(seen));
    h.ada.updateSettings({ compaction: { automatic: false, at: 0.8 } });
    const { id } = h.create();
    for (let i = 0; i < 14 && h.reply(id)?.body.finish !== "failed"; i++) await h.say(id, `message ${i}`);
    expect(h.reply(id)?.body).toMatchObject({ finish: "failed", problem: expect.stringMatching(/auto-compact is off/) });
    expect(compacted(h, id)).toBe(0);
    expect(seen).toEqual([]);
    await h.engine.compactNow(h.ada, id, "the port $& 8443");
    expect(seen[0]).toContain("keep this in particular: the port $& 8443");
    expect(compacted(h, id)).toBe(1);
    await h.say(id, "again");
    expect(h.reply(id)?.body.finish).toBe("stop");
  });
  it("does not summarise again and again when what is left is not the conversation", async () => {
    const h = await createHarness((r) => (JSON.stringify(r.messages.at(-1)).includes("about to be shortened") ? { text: "Goal: go on." } : { text: "ok" }));
    h.ada.updateSettings({ compaction: { automatic: true, at: 0.5 } });
    const { id } = h.create({ instructions: "rule ".repeat(15_000) });
    for (let i = 0; i < 3; i++) await h.say(id, `message ${i}`);
    expect(h.engine.contextUse(h.ada, id).used).toBeGreaterThan(h.engine.contextUse(h.ada, id).compactAt);
    expect(compacted(h, id)).toBe(0);
  });
  /** A small window fills quickly, which keeps these tests short. */
  const small = (h: Awaited<ReturnType<typeof createHarness>>, at: number) => { h.connections.updateModel("ada", h.ref, { contextSize: 8192 }); h.ada.updateSettings({ compaction: { automatic: true, at } }); };
  const isSummary = (r: { messages: { content: unknown }[] }) => JSON.stringify(r.messages.at(-1)).includes("about to be shortened");
  it("compacts in the middle of a long turn, keeps the task word for word, and goes on with it", async () => {
    const task = 'Look up all 20 records & write "a|b" to <out.txt>.';
    let lookups = 0;
    const h = await createHarness((r) => (isSummary(r) ? { text: "Goal: records." } : lookups < 20 ? { text: "note ".repeat(300), calls: [{ name: "lookup", args: { n: lookups++, size: 800 } }] } : { text: "All done." }), { ...withLookup, turnLimit: () => 60 });
    small(h, 0.5);
    const { id } = h.create();
    await h.say(id, task);
    expect(h.reply(id)?.body).toMatchObject({ text: "All done.", finish: "stop" });
    expect(lookups).toBe(20);
    const times = compacted(h, id);
    // Twice or more: the task must survive the second time too, when it is no longer among the messages.
    expect(times).toBeGreaterThan(1);
    expect(h.model.requests.filter(isSummary)).toHaveLength(times);
    for (const request of h.model.requests) expect(request.messages.filter((m) => m.role === "user").map((m) => String(m.content).split(task).length - 1)).toEqual([1, ...request.messages.filter((m) => m.role === "user").slice(1).map(() => 0)]);
    const last = h.model.requests.at(-1)?.messages[1];
    expect(String(last?.content)).toMatch(/Goal: records\.[\s\S]*has already begun/);
    expect(h.ada.conversations.path(id).filter((e) => e.kind === "user")).toHaveLength(1);
  });
  it("sends the files of the message being answered again, and says how much room was won", async () => {
    const picture = [{ type: "text" as const, text: "What is this?" }, { type: "image_url" as const, image_url: { url: "data:image/png;base64,AAAA" } }];
    const h = await createHarness((r) => ({ text: isSummary(r) ? "Goal: go on." : "word ".repeat(700) }), { userContent: (_s, event) => (event.body.text === "picture" ? picture : event.body.text) });
    small(h, 0.9);
    const { id } = h.create();
    for (let i = 0; i < 5; i++) await h.say(id, `message ${i}`);
    small(h, 0.5);
    expect(h.engine.contextUse(h.ada, id).due).toBe(true);
    await h.say(id, "picture");
    expect(compacted(h, id)).toBe(1);
    expect(JSON.stringify(h.model.requests.at(-1)?.messages)).toContain("data:image/png;base64,AAAA");
    const event = h.ada.conversations.path(id).findLast((e) => e.kind === "prefix");
    const room = event?.kind === "prefix" ? event.body.room : undefined;
    expect(room?.before).toBeGreaterThan(4096);
    expect(room?.after).toBeLessThan(2500);
  });
  it("does not compact again and again at the lowest level when the message itself is long", async () => {
    let lookups = 0;
    const h = await createHarness((r) => (isSummary(r) ? { text: "Goal: go on. ".repeat(75) } : lookups++ < 8 ? { calls: [{ name: "lookup", args: { n: lookups } }] } : { text: "done" }), withLookup);
    small(h, 0.3);
    const { id } = h.create();
    for (let i = 0; i < 3; i++) await h.say(id, `${i} ${"long ".repeat(2500)}`);
    expect(h.reply(id)?.body.text).toBe("done");
    // At most once for each message, never once for each step.
    expect(compacted(h, id)).toBeLessThanOrEqual(2);
    expect(compacted(h, id)).toBeGreaterThan(0);
  });
  it("summarises what is left of a long turn when it is too long even for that", async () => {
    let lookups = 0;
    let refused = false;
    const h = await createHarness((r) => {
      if (!isSummary(r)) return lookups < 14 ? { text: "note ".repeat(500), calls: [{ name: "lookup", args: { n: lookups++ } }] } : { text: "done" };
      if (!refused) { refused = true; return { error: { status: 400, message: "request exceeds the available context size" } }; }
      return { text: "Goal: go on." };
    }, withLookup);
    small(h, 0.5);
    const { id } = h.create();
    await h.say(id, "go");
    expect(h.reply(id)?.body.text).toBe("done");
    const second = h.model.requests.filter(isSummary)[1]?.messages ?? [];
    expect(second.map((m) => m.role).slice(0, 3)).toEqual(["system", "user", "assistant"]);
    expect(second.length).toBeGreaterThan(4);
  });
  it("asks for no longer a reply than still fits", async () => {
    const h = await createHarness(() => ({ text: "word ".repeat(700) }));
    small(h, 0.9);
    const { id } = h.create();
    for (let i = 0; i < 9; i++) await h.say(id, `message ${i}`);
    const { window } = h.engine.contextUse(h.ada, id);
    const asked = h.model.requests.filter((r) => !isSummary(r)).map((r) => r.max_tokens ?? 0);
    expect(asked[0]).toBe(window * 0.25);
    expect(Math.min(...asked)).toBeLessThan(window * 0.2);
  });
  it("tells an open conversation at once when the level changes", async () => {
    const h = await createHarness(() => ({ text: "word ".repeat(700) }));
    small(h, 0.8);
    const { id } = h.create();
    for (let i = 0; i < 4; i++) await h.say(id, `message ${i}`);
    h.pushed.length = 0;
    small(h, 0.3);
    h.engine.sendOpenContexts(h.ada);
    const [event] = h.pushed;
    expect(event).toMatchObject({ type: "conversation.context", id, context: { automatic: true, due: true, assumed: false } });
    if (event?.type === "conversation.context") expect(event.context.compactAt).toBeCloseTo(event.context.window * 0.3);
  });
  it("summarises and retries once when the backend says the prompt is too long", async () => {
    let refused = false;
    const h = await createHarness((r) => {
      if (JSON.stringify(r.messages.at(-1)).includes("about to be shortened")) return { text: "Goal: go on." };
      if (r.messages.length > 3 && !refused) { refused = true; return { error: { status: 400, message: "request exceeds the available context size" } }; }
      return { text: "ok" };
    });
    const { id } = h.create();
    await h.say(id, "one");
    await h.say(id, "two");
    expect(h.reply(id)?.body).toMatchObject({ text: "ok", finish: "stop" });
  });
  it("refuses an empty summary, also when the oldest messages had to be left out", async () => {
    const h = await createHarness((r) => (isSummary(r) ? { reasoning: "Hm." } : { text: "word ".repeat(3000) }));
    const { id } = h.create();
    for (let i = 0; i < 4; i++) await h.say(id, `message ${i}`);
    h.connections.learnFromRefusal("ada", await h.connections.resolve("ada", h.ref), 8192);
    await expect(h.engine.compactNow(h.ada, id)).rejects.toThrow(/did not produce a summary/);
    expect(JSON.stringify(h.model.requests.at(-1)?.messages)).not.toContain("message 0");
    expect(compacted(h, id)).toBe(0);
  });
  describe("a summary after the backend refused a prompt as too long", () => {
    /** Two exchanges; the second is refused once, and the summary then goes as told. */
    const refusedOnce = async (summary: Script) => {
      let refused = false;
      const h = await createHarness((r, i) => {
        if (isSummary(r)) return summary(r, i);
        if (r.messages.length > 3 && !refused) { refused = true; return { error: { status: 400, message: "request exceeds the available context size" } }; }
        return { text: "ok" };
      });
      const { id } = h.create();
      await h.say(id, "one");
      return { h, id };
    };
    it.each([
      ["the backend goes away", { error: { status: 500, message: "gone" } }, /gone/],
      ["the summary is empty", { text: "" }, /did not produce a summary/],
    ])("says what went wrong when %s", async (_what, answer, problem) => {
      const { h, id } = await refusedOnce(() => answer);
      await h.say(id, "two");
      expect(h.reply(id)?.body).toMatchObject({ finish: "failed", problem: expect.stringMatching(problem) });
      expect(h.log).toEqual([]);
    });
    it("can be stopped like a reply", async () => {
      const { h, id } = await refusedOnce(() => ({ text: "word ".repeat(50), delayMs: 20 }));
      const { finished } = await h.engine.send(h.ada, id, { text: "two", attachments: [] });
      await expect.poll(() => h.model.requests.some(isSummary)).toBe(true);
      await h.engine.stop(id);
      await finished;
      expect(h.reply(id)?.body.finish).toBe("stopped");
      expect(h.reply(id)?.body.problem).toBeUndefined();
      expect(h.log).toEqual([]);
    });
  });
  it("starts a new prefix only when the user changed their instructions, keeping the history", async () => {
    const h = await createHarness();
    const { id } = h.create();
    await h.say(id, "one");
    await h.say(id, "two");
    h.ada.updateSettings({ instructions: "Answer in French." });
    await h.say(id, "three");
    expect(h.ada.conversations.path(id).filter((e) => e.kind === "prefix").map((e) => e.body.reason)).toEqual(["start", "instructions"]);
    const last = h.model.requests.at(-1);
    expect(String(last?.messages[0]?.content)).toContain("Answer in French.");
    expect(texts(last as never).slice(1)).toEqual(["one", "Hello.", "two", "Hello.", "three"]);
  });
});

describe("branches", () => {
  it("edits an earlier message without touching the original", async () => {
    const h = await createHarness((r) => ({ text: `re: ${String(r.messages.at(-1)?.content)}` }));
    const { id } = h.create();
    await h.say(id, "one");
    const two = await h.say(id, "two");
    const { finished } = await h.engine.send(h.ada, id, { text: "deux", attachments: [] }, { parentId: two.parentId });
    await finished;
    expect(h.reply(id)?.body.text).toBe("re: deux");
    h.engine.selectBranch(h.ada, id, two.id);
    expect(h.reply(id)?.body.text).toBe("re: two");
  });
  it("keeps the conversation as it was when an edit is refused", async () => {
    const h = await createHarness();
    const { id } = h.create();
    const first = await h.say(id, "one");
    await h.say(id, "two");
    const before = h.ada.conversations.path(id).map((event) => event.id);
    const edit = (text: string) => h.engine.send(h.ada, id, { text, attachments: [] }, { parentId: first.parentId });
    await expect(edit("long ".repeat(60_000))).rejects.toThrow(/too long/);
    expect(h.ada.conversations.path(id).map((event) => event.id)).toEqual(before);
    // The first prefix goes too when the edit starts from nothing, and an open page follows the head it was last told.
    await expect(h.engine.send(h.ada, id, { text: "long ".repeat(60_000), attachments: [] }, { parentId: null })).rejects.toThrow(/too long/);
    expect(h.ada.conversations.path(id).map((event) => event.id)).toEqual(before);
    const heads = h.pushed.flatMap((event) => (event.type === "conversation.event" || event.type === "conversation.head" ? [event.head] : []));
    expect(heads.at(-1)).toBe(before.at(-1));
    expect(h.engine.isRunning(id)).toBe(false);
  });
  it("keeps what the model was to be told meanwhile when an edit is refused", async () => {
    let meanwhile: (() => void) | undefined;
    const h = await createHarness(undefined, { prefixParts: async () => { const now = meanwhile; meanwhile = undefined; now?.(); return []; } });
    const { id } = h.create();
    const first = await h.say(id, "one");
    await h.say(id, "two");
    const before = h.ada.conversations.path(id).map((event) => event.id);
    meanwhile = () => { h.engine.append(h.ada, id, "notice", { label: "mode", text: "The mode changed." }); };
    await expect(h.engine.send(h.ada, id, { text: "long ".repeat(60_000), attachments: [] }, { parentId: first.parentId })).rejects.toThrow();
    const after = h.ada.conversations.path(id);
    expect(after.slice(0, -1).map((event) => event.id)).toEqual(before);
    expect(after.at(-1)?.body).toEqual({ label: "mode", text: "The mode changed." });
  });
  it("says why another answer could not begin, and keeps the choice, the earlier answer and what the model was to be told meanwhile", async () => {
    let meanwhile: (() => void) | undefined;
    const h = await createHarness(undefined, { prefixParts: async () => { const now = meanwhile; meanwhile = undefined; if (now) { now(); throw new Error("No."); } return []; } });
    const { id } = h.create();
    const first = await h.say(id, "one");
    const answer = h.reply(id)?.id as string;
    meanwhile = () => { h.engine.append(h.ada, id, "notice", { label: "mode", text: "The mode changed." }); };
    const other = { ...h.ref, model: "other" };
    await h.engine.regenerate(h.ada, id, first.id, other);
    await expect.poll(() => h.engine.isRunning(id)).toBe(false);
    expect(h.reply(id)).toMatchObject({ body: { finish: "failed", problem: expect.any(String) } });
    expect(h.ada.conversations.path(id).at(-2)?.body).toEqual({ label: "mode", text: "The mode changed." });
    expect(h.ada.conversation(id)).toMatchObject({ model: h.ref, nextModel: other });
    h.engine.selectBranch(h.ada, id, answer);
    expect(h.reply(id)?.id).toBe(answer);
  });
  it("is not busy for good when the database fails just as a message is sent", async () => {
    const h = await createHarness();
    const { id } = h.create();
    await h.say(id, "one");
    const head = vi.spyOn(h.ada.conversations, "head").mockImplementationOnce(() => { throw new Error("The database is away."); });
    await expect(h.say(id, "two")).rejects.toThrow(/away/);
    head.mockRestore();
    expect(h.engine.isRunning(id)).toBe(false);
    await h.say(id, "three");
  });
  it("search finds words, code and nothing from other people", async () => {
    const h = await createHarness(() => ({ text: "Use parse_date(x) here" }));
    const { id } = h.create();
    await h.say(id, "How do I handle Ålesund timestamps?");
    for (const query of ["timestamps", "alesund", "timest", "se_date(", "handle timestamps"]) expect(h.ada.conversations.search(query).map((hit) => hit.conversationId), query).toContain(id);
    expect(h.spaces.get("eve").conversations.search("timestamps")).toEqual([]);
  });
});

it("incognito leaves nothing behind", async () => {
  const h = await createHarness(() => ({ text: "zanzibar reply" }));
  const { id } = h.create({ incognito: true });
  await h.say(id, "my zanzibar secret");
  expect(h.ada.conversations.list()).toEqual([]);
  expect(h.ada.conversations.search("zanzibar")).toEqual([]);
  const folder = h.ada.conversationFolder(id);
  h.ada.deleteConversation(id);
  expect(existsSync(folder)).toBe(false);
  expect(() => h.ada.conversation(id)).toThrow();
  for (const table of h.ada.db.tables()) expect(JSON.stringify(h.ada.db.all(`SELECT * FROM "${table}"`)), table).not.toContain("zanzibar");
});
it("one person cannot name another's conversation", async () => {
  const h = await createHarness();
  const { id } = h.create();
  const eve = h.spaces.get("eve");
  expect(() => h.engine.view(eve, id)).toThrow(/no longer exists/);
  await expect(h.engine.send(eve, id, { text: "hi", attachments: [] })).rejects.toThrow(/no longer exists/);
});
