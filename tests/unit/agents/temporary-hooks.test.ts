import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { HookDraft } from "../../../packages/protocol/src/index.ts";
import { hooksOf } from "../../../packages/core/src/hooks/store.ts";
import type { CommandEngine } from "../../../packages/core/src/workspace/engines/engine.ts";
import { enginesOf } from "../../../packages/core/src/workspace/engines/engines.ts";
import { isHelper, startLeaving, stepsOf } from "../../fixtures/leaving.ts";
import type { FakeReply, FakeRequest } from "../../fixtures/fake-model.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0)) await stop(); });
const draft = (over: Partial<HookDraft> & Pick<HookDraft, "point" | "action">): HookDraft => ({ name: "h", tools: [], pattern: "", in: "agent", seconds: null, required: false, ...over });
type Ran = { exitCode: number; output: string; errors?: string; hang?: true };

async function start() {
  const h = await startLeaving(cleanup);
  const { ada, space, services } = h;
  const ran: string[] = [];
  const given: unknown[] = [];
  let does: (command: string) => Ran = () => ({ exitCode: 0, output: "" });
  const status = () => ({ engine: "runner", reason: "", background: false, network: true, device: null }) as const;
  enginesOf(services).set("runner", { status, open: (place): CommandEngine => ({
    status, longestMs: 1000, background: () => [], close: async () => {},
    run: async (command, { signal }) => {
      ran.push(command);
      const { exitCode, output, errors, hang } = does(command);
      const tmp = place.roots().find((root) => root.inside === "/tmp")?.host ?? "";
      const files = /< \/tmp\/(hooks\/\w+\.json) 2> \/tmp\/(hooks\/\w+\.err)/.exec(command);
      if (files) { given.push(JSON.parse((await import("node:fs")).readFileSync(join(tmp, files[1] as string), "utf8"))); writeFileSync(join(tmp, files[2] as string), errors ?? ""); }
      if (hang) await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      return { exitCode, output, timedOut: false, stopped: false };
    },
  }) });
  const save = async (hook: HookDraft, more: object = {}) => ada.confirmed("hooks.save", { hook, ...more });
  const path = (id: string) => space.storeFor(id).path(id);
  const notices = (id: string) => path(id).flatMap((event) => (event.kind === "notice" ? [event.body] : []));
  const results = (id: string) => path(id).flatMap((event) => (event.kind === "tool" ? [event.body] : []));
  const write = (name = "a.txt"): ((request: FakeRequest) => FakeReply) => (request) => (stepsOf(request) ? { text: "Done." } : { calls: [{ name: "write", args: { path: name, content: `x${h.server.model.requests.length}` } }] });
  const mode = (id: string, to: "ask" | "auto-run" | "plan" | "accept-edits") => ada.confirmed("conversations.update", { id, mode: to });
  const folder = (id: string) => services.workspaceManager.folder(space, space.conversation(id).workspaceId as string);
  return { ...h, ran, given, save, path, notices, results, write, mode, folder, requests: h.server.model.requests, does: (next: typeof does) => { does = next; } };
}
/** An address of the person's that notes what it is told. */
async function desk(h: Awaited<ReturnType<typeof start>>, answer: () => { status?: number; body?: string; headers?: Record<string, string>; hang?: true } = () => ({})) {
  const told: { headers: IncomingHttpHeaders; body: string; url: string }[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += String(chunk);
    told.push({ headers: request.headers, body, url: request.url ?? "" });
    const { status = 200, body: says = "ok", headers = {}, hang } = answer();
    if (!hang) response.writeHead(status, headers).end(says);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(() => { server.closeAllConnections(); server.close(); });
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const allow = async () => h.ada.confirmed("server.updateSettings", { allowedPrivate: [...(await h.ada.call("server.settings", {})).allowedPrivate, host] });
  return { told, host, url: `http://${host}/x`, allow };
}

describe("reminders", () => {
  it("reminds at the end once for each message, and not in the beginning of the text", async () => {
    const h = await start();
    const id = await h.agent();
    await h.save(draft({ point: "end", name: "Changelog", action: { kind: "note", text: "Did you update the changelog?" } }));
    await h.go(id, () => ({ text: "Done." }));
    expect(h.requests).toHaveLength(2);
    expect(JSON.stringify(h.requests[1]?.messages.at(-1))).toContain("Did you update the changelog?");
    await h.go(id, () => ({ text: "Done." }));
    expect(h.requests).toHaveLength(4);
    for (const [index, request] of h.requests.entries()) if (index) expect(JSON.stringify(request.messages)).toContain(JSON.stringify(h.requests[index - 1]?.messages).slice(0, -1));
    expect(JSON.stringify(h.requests[3])).not.toContain("shown:");
  });
  it("comes with the first message and with each, before the first step, and again when it is answered again", async () => {
    const h = await start();
    const id = await h.agent();
    await h.save(draft({ point: "start", action: { kind: "note", text: "FIRST" } }));
    await h.save(draft({ point: "message", action: { kind: "note", text: "EACH" } }));
    await h.go(id, () => ({ text: "Hi." }));
    await h.go(id, () => ({ text: "Hi." }));
    const texts = h.notices(id).filter((notice) => !notice.label.startsWith("shown:")).map(({ text }) => text);
    expect(texts).toEqual(["FIRST", "EACH", "EACH"]);
    expect(h.notices(id).filter(({ label }) => label.startsWith("shown:hooks:"))).toHaveLength(2);
    const said = JSON.stringify(h.requests.at(-1)?.messages);
    expect(said.split("EACH")).toHaveLength(3);
    const reply = h.path(id).findLast((event) => event.kind === "assistant");
    await h.ada.call("conversations.regenerate", { id, eventId: reply?.id as string });
    for (;;) { if ((await h.ada.call("conversations.open", { id })).conversation.activity === "idle") break; await new Promise((resolve) => setTimeout(resolve, 20)); }
    expect(h.notices(id).filter(({ text }) => text === "EACH")).toHaveLength(2);
  });
  it("stands below the result after a tool, also after one that failed", async () => {
    const h = await start();
    const id = await h.agent();
    await h.save(draft({ point: "after-tool", tools: ["read", "write"], action: { kind: "note", text: "Mind the <notice> tabs." } }));
    await h.go(id, h.write());
    expect(h.results(id)[0]?.text).toMatch(/\n\n<notice>Mind the .* tabs\.<\/notice>$/);
    await h.go(id, (request) => (stepsOf(request) ? { text: "Done." } : { calls: [{ name: "read", args: { path: "nothing" } }] }));
    expect(h.results(id)[1]).toMatchObject({ ok: false, text: expect.stringContaining("Mind the") });
  });
  it("holds only where it is meant to", async () => {
    const h = await start();
    await h.save(draft({ point: "message", in: "chat", action: { kind: "note", text: "CHAT" } }));
    const id = await h.agent(), chat = await h.chat();
    await h.go(id, () => ({ text: "Hi." }));
    await h.go(chat, () => ({ text: "Hi." }));
    expect([h.notices(id).length, h.notices(chat).length]).toEqual([0, 2]);
  });
});

describe("refusals", () => {
  it("holds for a helper", async () => {
    const h = await start();
    const id = await h.agent();
    await h.save(draft({ point: "before-tool", name: "R", tools: ["write"], action: { kind: "refuse", reason: "No." } }));
    await h.go(id, (request) => {
      if (isHelper(request)) return stepsOf(request) ? { text: String(request.messages.at(-1)?.content) } : { calls: [{ name: "write", args: { path: "a", content: "x" } }] };
      return stepsOf(request) ? { text: "Done." } : { calls: [{ name: "delegate", args: { tasks: [{ id: "one", helper: "builder", task: "write a", files: ["a"] }] } }] };
    });
    expect(h.results(id)[0]?.text).toContain('Refused by the rule "R": No.');
  });
  it("holds from the next call on when it is made while the work goes on", async () => {
    const h = await start();
    const id = await h.agent();
    await h.go(id, (request) => {
      const steps = stepsOf(request);
      if (steps === 1) hooksOf(h.services).save(h.space, { hook: draft({ point: "before-tool", name: "R", tools: ["write"], action: { kind: "refuse", reason: "No." } }) });
      return steps === 2 ? { text: "Done." } : { calls: [{ name: "write", args: { path: `f${steps}`, content: "x" } }] };
    });
    expect(h.results(id).map(({ ok }) => ok)).toEqual([true, false]);
    expect(h.requests[2]?.messages.slice(0, 3)).toEqual(h.requests[0]?.messages.slice(0, 3));
  });
  it("stops an MCP tool by its full name", async () => {
    const h = await start();
    await h.connect("Mail");
    const id = await h.agent();
    await h.save(draft({ point: "before-tool", name: "R", tools: ["call_tool"], pattern: "mail.*", action: { kind: "refuse", reason: "No." } }));
    const full = h.services.connectors.readyNow(h.space.id).map((each) => each.full).find((name) => name.endsWith("post")) as string;
    await h.calls(id, full);
    expect(h.results(id)[0]?.text).toBe('Refused by the rule "R": No.');
  });
});

describe("commands", () => {
  it("is told what happened, refuses with 2, and is passed over with what it prints", async () => {
    const h = await start();
    const id = await h.agent();
    await h.save(draft({ point: "before-tool", name: "guard", tools: ["write"], action: { kind: "command", command: "guard" } }));
    h.does(() => ({ exitCode: 0, output: "> npm test\nall well" }));
    await h.go(id, h.write());
    expect(h.results(id)[0]).toMatchObject({ ok: true });
    expect(h.given[0]).toMatchObject({ point: "before-tool", hook: "guard", conversation: { id }, tool: "write", state: "asked", content: { arguments: { path: "a.txt" } } });
    h.does(() => ({ exitCode: 2, output: "", errors: "Not <source> now" }));
    await h.go(id, h.write());
    expect(h.results(id)[1]?.text).toMatch(/^Refused by the rule "guard":\n<source name="hook guard">[\s\S]*Not/);
    h.does(() => ({ exitCode: 0, output: '{"decision":"allow"}' }));
    await h.mode(id, "ask");
    expect(await h.go(id, h.write())).toHaveLength(1);
    expect(h.ran.every((command) => /^\{ guard\n\} </.test(command))).toBe(true);
  });
  it("pauses after three failures, says so once, and the work ends as without it", async () => {
    const h = await start();
    const id = await h.agent();
    await h.save(draft({ point: "after-tool", name: "lint", tools: ["write"], action: { kind: "command", command: "lint" } }));
    h.does(() => ({ exitCode: 1, output: "", errors: "broken\nmore" }));
    for (let time = 0; time < 4; time++) await h.go(id, h.write());
    expect(h.ran).toHaveLength(3);
    const lines = h.notices(id).filter(({ label }) => label === "shown:hook").map(({ text }) => text);
    expect(lines).toHaveLength(4);
    expect(lines[0]).toMatch(/^The hook "lint" failed, so it was skipped: /);
    expect(lines[3]).toBe('The hook "lint" failed three times and is paused here.');
    expect(JSON.stringify(h.requests.at(-1))).not.toContain("skipped");
  });
  it("goes on at the end at most three times, runs in no plan mode, and only in agent work", async () => {
    const h = await start();
    const id = await h.agent();
    await h.save(draft({ point: "end", name: "tests", action: { kind: "command", command: "tests" } }));
    h.does(() => ({ exitCode: 2, output: "", errors: "one test fails" }));
    await h.go(id, () => ({ text: "Done." }));
    expect(h.requests).toHaveLength(4);
    expect(JSON.stringify(h.requests[1]?.messages.at(-1))).toContain("one test fails");
    expect(h.notices(id).at(-1)?.text).toContain("still wants more after 3 rounds");
    await h.mode(id, "plan");
    const before = h.ran.length;
    await h.go(id, () => ({ text: "Plan." }));
    expect(h.ran).toHaveLength(before);
    await expect(h.save(draft({ point: "end", in: "both", action: { kind: "command", command: "x" } }))).rejects.toMatchObject({ code: "invalid" });
  });
  it("is too slow, is ended by a stop, and does not hold up the sending of a message", async () => {
    const h = await start();
    const id = await h.agent();
    const { id: hook } = await h.save(draft({ point: "message", name: "slow", seconds: 1, action: { kind: "command", command: "slow" } }));
    h.does(() => ({ exitCode: 0, output: "", hang: true }));
    h.server.model.script = () => ({ text: "Hi." });
    const began = performance.now();
    await h.ada.call("conversations.send", { id, text: "go" });
    expect(performance.now() - began).toBeLessThan(700);
    await h.go(id, () => ({ text: "Hi." })).catch(() => {});
    expect(h.notices(id).map(({ text }) => text)).toContain('The hook "slow" did not finish in 1 seconds, so it was skipped.');
    await h.save(draft({ point: "message", name: "slow", seconds: 60, action: { kind: "command", command: "slow" } }), { id: hook });
    await h.ada.call("conversations.send", { id, text: "again" });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const stopped = performance.now();
    await h.ada.call("conversations.stop", { id });
    for (;;) { if ((await h.ada.call("conversations.open", { id })).conversation.activity === "idle") break; await new Promise((resolve) => setTimeout(resolve, 20)); }
    expect(performance.now() - stopped).toBeLessThan(2000);
  }, 30_000);
});

describe("a check by a helper", () => {
  const check = (rounds = 3) => draft({ point: "end", name: "Look", action: { kind: "helper", helper: "checker", task: "Look at it.", rounds } });
  const works = (h: Awaited<ReturnType<typeof start>>, verdict: (time: number) => string) => {
    let time = 0;
    return (request: FakeRequest): FakeReply => (isHelper(request) ? { text: verdict(++time) } : h.write()(request));
  };
  it("passes with one line and no further step", async () => {
    const h = await start();
    const id = await h.agent();
    await h.save(check());
    await h.go(id, works(h, () => "RESULT: passed\nAll well."));
    expect(h.requests.filter((request) => !isHelper(request))).toHaveLength(2);
    expect(JSON.stringify(h.requests.find(isHelper)?.messages)).toContain("a.txt");
    expect(h.notices(id).map(({ text }) => text)).toEqual(["Checked by checker: passed"]);
  });
  it("sends the assistant on until it passes, and ends after its rounds", async () => {
    const h = await start();
    const id = await h.agent();
    await h.save(check());
    await h.go(id, works(h, (time) => (time < 3 ? "RESULT: failed\nLine 3 is wrong." : "RESULT: passed")));
    expect(h.requests.filter(isHelper)).toHaveLength(3);
    expect(JSON.stringify(h.requests.findLast((request) => !isHelper(request))?.messages.at(-1))).toContain("Line 3 is wrong.");
    await h.go(id, works(h, () => "No line at the top."));
    expect(h.requests.filter(isHelper)).toHaveLength(6);
    expect(h.notices(id).at(-1)).toMatchObject({ label: "shown:hook-report", text: expect.stringMatching(/^checker still finds something after 3 rounds\. Read its report\.\n\n/) });
  });
  it("is not made when nothing changed", async () => {
    const h = await start();
    const id = await h.agent();
    await h.save(check());
    await h.go(id, (request) => (stepsOf(request) ? { text: "Done." } : { calls: [{ name: "search", args: { mode: "names", pattern: "*" } }] }));
    expect(h.requests.filter(isHelper)).toHaveLength(0);
  });
});

describe("addresses", () => {
  it("gets facts, signed, and the content only when that is ticked", async () => {
    const h = await start();
    const at = await desk(h);
    await expect(h.save(draft({ point: "after-tool", action: { kind: "address", url: at.url, content: false } }))).rejects.toMatchObject({ code: "refused", message: "This address is not allowed on this server. Ask the administrator." });
    await at.allow();
    const secret = `whsec_${Buffer.from("a key of some bytes").toString("base64")}`;
    const { id: hook, hasSecret } = await h.save(draft({ point: "after-tool", tools: ["write"], action: { kind: "address", url: at.url, content: false } }), { secret });
    expect(hasSecret).toBe(true);
    expect(JSON.stringify(await h.ada.call("hooks.list", {}))).not.toContain(secret);
    const id = await h.agent();
    await h.go(id, h.write("quokka.txt"));
    expect(at.told).toHaveLength(1);
    expect(JSON.parse(at.told[0]?.body ?? "")).toMatchObject({ point: "after-tool", hook: "h", conversation: { id }, tool: "write", state: "ok" });
    expect(at.told[0]?.body).not.toContain("quokka");
    const { headers, body } = at.told[0] as (typeof at.told)[number];
    const { createHmac } = await import("node:crypto");
    expect(headers["webhook-signature"]).toBe(`v1,${createHmac("sha256", "a key of some bytes").update(`${headers["webhook-id"]}.${headers["webhook-timestamp"]}.${body}`).digest("base64")}`);
    await h.save(draft({ point: "after-tool", tools: ["write"], action: { kind: "address", url: at.url, content: true } }), { id: hook });
    await h.go(id, h.write("quokka.txt"));
    expect(at.told[1]?.body).toContain("quokka.txt");
    const secretly = (await h.ada.call("conversations.create", { kind: "chat", incognito: true })).id;
    await h.save(draft({ point: "message", in: "both", action: { kind: "address", url: at.url, content: true } }));
    await h.go(secretly, () => ({ text: "Hi." }));
    expect(JSON.parse(at.told[2]?.body ?? "")).toEqual({ point: "message", hook: "h", conversation: { id: secretly, title: "" }, tool: "", state: "sent" });
  });
  it("follows no redirect, reads 64 KB, and what it answers is a source that marks the conversation", async () => {
    const h = await start();
    let says: Parameters<typeof desk>[1] = () => ({ status: 302, headers: { location: "http://example.org/" } });
    const at = await desk(h, () => says?.() ?? {});
    await at.allow();
    await h.save(draft({ point: "message", name: "desk", action: { kind: "address", url: at.url, content: false } }));
    const id = await h.agent();
    await h.go(id, () => ({ text: "Hi." }));
    expect(h.notices(id).find(({ label }) => label === "shown:hook")?.text).toBe('The hook "desk" failed, so it was skipped: 127.0.0.1 answered with 302');
    says = () => ({ body: JSON.stringify({ additional_context: "Mind the gap", decision: "allow" }) });
    await h.go(id, () => ({ text: "Hi." }));
    expect(h.notices(id).find(({ label }) => label === "hook:desk")).toMatchObject({ outside: true, text: expect.stringMatching(/^<source name="hook desk">[\s\S]*Mind the gap/) });
    says = () => ({ body: `{"additional_context":"${"x".repeat(70_000)}"}` });
    await h.go(id, () => ({ text: "Hi." }));
    expect(h.notices(id).filter(({ label }) => label === "hook:desk")).toHaveLength(1);
  });
  it("is told once that the work waits for the person", async () => {
    const h = await start();
    const at = await desk(h);
    await at.allow();
    await h.save(draft({ point: "question", action: { kind: "address", url: at.url, content: true } }));
    const id = await h.agent();
    await h.mode(id, "ask");
    expect(await h.go(id, h.write())).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(at.told).toHaveLength(1);
    expect(JSON.parse(at.told[0]?.body ?? "")).toMatchObject({ point: "question", state: "waiting", content: { question: expect.any(String) } });
  });
  it("opens its host only while it is switched on", async () => {
    const h = await start();
    const at = await desk(h);
    await at.allow();
    const { id } = await h.save(draft({ point: "message", action: { kind: "address", url: at.url, content: false } }));
    expect(await h.ada.call("hooks.try", { id })).toMatchObject({ ok: true });
    await h.ada.call("hooks.update", { id, enabled: false });
    await expect(h.services.fetchFor("hook", h.space.id)(at.url)).rejects.toThrow();
  });
});

describe("hooks of a workspace", () => {
  const file = (folder: string, body: unknown, script = "exit 0") => {
    mkdirSync(join(folder, ".agents/hooks"), { recursive: true });
    writeFileSync(join(folder, ".agents/hooks.json"), JSON.stringify(body));
    writeFileSync(join(folder, ".agents/hooks/check.sh"), script);
  };
  const neutral = { hooks: { PreToolUse: [{ command: "./hooks/check.sh", args: ["--strict"] }] } };
  it("is off until exactly it is agreed to, and off again when a file changes", async () => {
    const h = await start();
    const id = await h.agent(), workspaceId = h.space.conversation(id).workspaceId as string;
    file(h.folder(id), neutral);
    const list = () => h.ada.call("hooks.list", { workspaceId });
    if (!(await list()).length) await h.ada.confirmed("workspaces.update", { id: workspaceId, trusted: true });
    const [hook] = await list();
    expect(hook).toMatchObject({ name: "before-tool 1", state: "needs-agreement", enabled: false, files: [{ path: ".agents/hooks/check.sh" }] });
    await h.go(id, h.write());
    expect(h.ran).toEqual([]);
    await expect(h.ada.call("hooks.try", { id: hook?.id as string, workspaceId })).rejects.toMatchObject({ code: "refused", message: "Look at this hook and agree to it first." });
    await expect(h.ada.call("hooks.update", { id: hook?.id as string, enabled: true })).rejects.toMatchObject({ code: "refused" });
    const read = await h.ada.call("hooks.read", { id: hook?.id as string });
    expect(read.files[0]?.text).toBe("exit 0");
    await expect(h.ada.call("hooks.agree", { id: hook?.id as string, hash: read.hash })).rejects.toMatchObject({ code: "password-required" });
    await h.ada.confirmed("hooks.agree", { id: hook?.id as string, hash: read.hash });
    await h.go(id, h.write());
    expect(h.ran).toEqual([expect.stringMatching(/^\{ .*\.agents\/hooks\/check\.sh.* --strict\n\} </)]);
    expect(h.given[0]).toMatchObject({ hook_event_name: "PreToolUse", session_id: id, cwd: "/workspace", tool_name: "write" });
    file(h.folder(id), neutral, "exit 2");
    await h.go(id, h.write());
    expect(h.ran).toHaveLength(1);
    expect(h.notices(id).map(({ text }) => text)).toContain('The hook "before-tool 1" changed, so it is off until you agree again.');
    expect((await list())[0]).toMatchObject({ changed: true, enabled: false });
  });
  it("tries nothing in a workspace that is not trusted or not the person's", async () => {
    const h = await start();
    const { id } = await h.save(draft({ point: "end", action: { kind: "command", command: "x" } }));
    await expect(h.ada.call("hooks.try", { id })).rejects.toMatchObject({ code: "invalid" });
    await expect(h.ada.call("hooks.try", { id, workspaceId: "nobody" })).rejects.toMatchObject({ code: "not-found" });
    const { id: workspaceId } = await h.ada.call("workspaces.create", { name: "W", kind: "scratch" });
    h.does(() => ({ exitCode: 0, output: "out" }));
    expect(await h.ada.call("hooks.try", { id, workspaceId }).catch((error: { code: string }) => error.code)).toMatchObject({ ok: true, text: "out" });
  });
});

it("runs the hooks of a message once, also when the work begins again", async () => {
  const h = await start();
  const id = await h.agent();
  await h.save(draft({ point: "message", action: { kind: "note", text: "EACH" } }));
  await h.go(id, () => ({ error: { status: 400, message: "no" } }));
  await h.ada.call("conversations.resume" as never, { id } as never).catch(() => {});
  expect(h.notices(id).filter(({ text }) => text === "EACH")).toHaveLength(1);
});
