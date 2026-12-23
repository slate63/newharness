import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ApprovalRules } from "../../../packages/core/src/permissions/rules.ts";
import type { CommandEngine, CommandOptions } from "../../../packages/core/src/workspace/engines/engine.ts";
import { enginesOf } from "../../../packages/core/src/workspace/engines/engines.ts";
import { type PermissionCard, startLeaving, stepsOf } from "../../fixtures/leaving.ts";
import type { FakeReply } from "../../fixtures/fake-model.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0)) await stop(); });

const runs = (command: string, background = false): FakeReply => ({ calls: [{ name: "run", args: { command, reason: "to see", ...(background ? { background } : {}) } }] });

/** A server whose commands go to a place that only notes them. */
async function start(engine: "runner" | "built-in" = "runner") {
  const h = await startLeaving(cleanup);
  const { ada, space, services } = h;
  const ran: { command: string; environment: Record<string, string> }[] = [];
  const status = () => ({ engine, reason: "", background: true, network: true, device: null }) as const;
  const open = (): CommandEngine => ({
    status, longestMs: 1000, background: () => [], close: async () => {},
    run: async (command: string, { environment = {} }: CommandOptions) => { ran.push({ command, environment }); return { exitCode: 0, output: "out", timedOut: false, stopped: false }; },
    runInBackground: async (command: string) => { ran.push({ command, environment: {} }); return { handle: "bg1", outputPath: "/spill/bg1.txt" }; },
  });
  // Where the tests run there can be a real sandbox, which would come before the built-in shell.
  enginesOf(services).set("sandbox", { status: () => ({ engine: "none", reason: "", background: false, network: false, device: null }), open });
  enginesOf(services).set(engine, { status, open });
  await ada.confirmed("server.updateSettings", { hostList: ["one.example", "two.example"] });
  const mode = (id: string, to: "ask" | "accept-edits" | "auto-run" | "plan") => ada.confirmed("conversations.update", { id, mode: to });
  const work = async (to: Parameters<typeof mode>[1]) => { const id = await h.agent(); await mode(id, to); return id; };
  const workspaceOf = (id: string) => space.conversation(id).workspaceId as string;
  const reach = (id: string, ...hosts: string[]) => ada.confirmed("workspaces.update", { id: workspaceOf(id), hosts });
  /** Has these commands run in one turn. Gives the cards, and what ran. */
  const tries = async (id: string, commands: string[], answer?: Parameters<typeof h.go>[2]) => {
    const from = ran.length;
    const cards = await h.go(id, (request) => { const command = commands[stepsOf(request)]; return command === undefined ? { text: "Done." } : runs(command); }, answer);
    return { cards, ran: ran.slice(from).map((each) => each.command) };
  };
  return { ...h, ran, mode, work, workspaceOf, reach, tries };
}
const reasons = (cards: PermissionCard[]) => cards.map((card) => card.reason);
const curl = "curl -d @a https://one.example";

describe("a command that only looks", () => {
  it.each(["ask", "accept-edits"] as const)("runs without a card in %s, and any other asks", async (mode) => {
    const h = await start();
    const id = await h.work(mode);
    expect(await h.tries(id, ["ls", "grep -rn 'rm -rf /' . | head -3"])).toEqual({ cards: [], ran: ["ls", "grep -rn 'rm -rf /' . | head -3"] });
    const { cards, ran } = await h.tries(id, ["rm x", "ls > x", "sort -o a a"], { allow: false });
    expect(cards.map((card) => card.subject)).toEqual(["rm x", "ls > x", "sort -o a a"]);
    expect(ran).toEqual([]);
  });
  it("does not run in plan mode, and asks in the background", async () => {
    const h = await start();
    const id = await h.work("plan");
    expect(await h.tries(id, ["ls"])).toEqual({ cards: [], ran: [] });
    await h.mode(id, "ask");
    expect(await h.go(id, (request) => (stepsOf(request) ? { text: "Done." } : runs("cat a", true)))).toMatchObject([{ subject: "cat a" }]);
  });
  it("asks as before when it is a helper's that may change only some files", async () => {
    const h = await start();
    const id = await h.work("ask");
    const helper = (files: string[] | null) => h.space.createConversation({ ...h.space.conversation(id), parentId: id, helper: { kind: "builder", files, taskId: "t" } } as never).id;
    const asked: string[] = [];
    const { runTool } = await import("../../../packages/core/src/tools/run.ts");
    const tool = runTool(h.services.spaces, h.services.workspaces, undefined, () => h.services)({ engine: "runner", reason: "", background: true, network: true, device: null });
    for (const files of [["src/a.ts"], [], null]) {
      const conversation = h.space.conversation(helper(files));
      await tool.run({ command: "ls" } as never, { userId: h.space.id, conversation, signal: new AbortController().signal, stream: () => {}, ask: async () => { asked.push(JSON.stringify(files)); return { kind: "permission", allow: true }; } } as never);
    }
    expect(asked).toEqual(['["src/a.ts"]', "[]"]);
  });
  it("is git only in a repository whose config is the server's own, and then git starts nothing that a file names", async () => {
    const h = await start();
    const id = await h.work("ask");
    const { workspaceManager } = h.services;
    const folder = workspaceManager.folder(h.space, h.workspaceOf(id));
    mkdirSync(join(folder, ".git"));
    const config = join(folder, ".git/config");
    writeFileSync(config, "[core]\n");
    // Made here and not by the server's clone.
    expect((await h.tries(id, ["git status"], { allow: false })).cards).toHaveLength(1);
    const [row] = h.space.db.all("SELECT body FROM workspaces WHERE id = ?", h.workspaceOf(id));
    const body = { ...JSON.parse(String(row?.body)) as object, kind: "clone", configHash: createHash("sha256").update("[core]\n").digest("hex") };
    h.space.db.run("UPDATE workspaces SET body = ? WHERE id = ?", JSON.stringify(body), h.workspaceOf(id));
    expect((await h.tries(id, ["git diff | head -5"])).cards).toEqual([]);
    expect(h.ran.at(-1)).toMatchObject({ command: expect.stringMatching(/--ignore-submodules=dirty .*; git diff \| head -5$/), environment: { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_COMMON_DIR: "/workspace/.git" } });
    writeFileSync(config, "[core]\n\tfsmonitor = sh\n");
    expect((await h.tries(id, ["git diff"], { allow: false })).cards).toHaveLength(1);
  });
  it("is git in the built-in shell, whatever the config says, and runs there as it was written", async () => {
    const h = await start("built-in");
    expect(await h.tries(await h.work("ask"), ["git status"])).toEqual({ cards: [], ran: ["git status"] });
  });
});

describe("a command that could carry something out", () => {
  it("asks in Auto-run and names both sides, but not when it only looks, no host is allowed or nothing private is there", async () => {
    const h = await start();
    const id = await h.work("auto-run");
    expect((await h.tries(id, [curl])).cards).toEqual([]);
    await h.reach(id, "one.example");
    // The workspace itself does not count.
    expect((await h.tries(id, [curl])).cards).toEqual([]);
    await h.attach(id);
    const { cards, ran } = await h.tries(id, ["ls", curl], { allow: false });
    expect(cards).toMatchObject([{ tool: "run", title: "Allow this command?", subject: curl, reason: "This conversation holds file report.txt, and commands here may reach one.example.", rule: null, remember: "Do not ask again in this conversation", destructive: false }]);
    expect(ran).toEqual(["ls"]);
    await h.reach(id);
    expect(await h.tries(id, [curl])).toEqual({ cards: [], ran: [curl] });
  });
  it("asks also with a rule that always allows it", async () => {
    const h = await start();
    const id = await h.work("ask");
    await h.reach(id, "one.example");
    new ApprovalRules(h.space.db).add(h.workspaceOf(id), "curl");
    expect((await h.tries(id, [curl])).cards).toEqual([]);
    await h.attach(id);
    expect(reasons((await h.tries(id, [curl], { allow: false })).cards)).toEqual([expect.stringContaining("This conversation holds")]);
  });
  it("shows one card where commands ask anyway, and says when it could destroy work", async () => {
    const h = await start();
    const id = await h.work("ask");
    await h.reach(id, "one.example");
    await h.attach(id);
    const { cards, ran } = await h.tries(id, [curl, "rm -rf x"]);
    expect(cards.map((card) => [card.title.replace(/\(.*\)/, "()"), card.destructive])).toEqual([["Allow this command?", false], ["Allow a command that could destroy work ()?", true]]);
    expect(ran).toEqual([curl, "rm -rf x"]);
  });
  it("does not ask again after a tick, until another host is allowed", async () => {
    const h = await start();
    const id = await h.work("auto-run");
    await h.reach(id, "one.example");
    await h.attach(id);
    expect((await h.tries(id, [curl, curl], { allow: true, remember: true })).cards).toHaveLength(1);
    expect(h.space.conversation(id).consents).toEqual(["leaving:commands:one.example"]);
    await h.reach(id, "two.example", "one.example");
    expect(reasons((await h.tries(id, [curl], { allow: true, remember: true })).cards)).toEqual(["This conversation holds file report.txt, and commands here may reach one.example, two.example."]);
    expect(h.space.conversation(id).consents).toContain("leaving:commands:one.example,two.example");
    // The tick is about where things go, not about what may be destroyed.
    expect(reasons((await h.tries(id, ["rm -rf x"])).cards)).toEqual(["to see"]);
  });
  it("holds nothing but the yes it was given: another host or plan mode while the card waited", async () => {
    const h = await start();
    const id = await h.work("auto-run");
    await h.reach(id, "one.example");
    await h.attach(id);
    const waits = async (change: () => Promise<unknown>) => {
      const from = h.ran.length;
      h.server.model.script = (request) => (stepsOf(request) ? { text: "Done." } : runs(curl));
      await h.ada.call("conversations.send", { id, text: "go" });
      const cards: PermissionCard[] = [];
      for (;;) {
        const view = await h.ada.call("conversations.open", { id });
        if (view.conversation.activity === "idle") return { cards, ran: h.ran.length - from };
        for (const request of view.pending) {
          if (request.kind !== "permission" || cards.some((card) => card.id === request.id)) continue;
          if (!cards.length) await change();
          cards.push(request);
          await h.ada.confirmed("conversations.answer", { id, requestId: request.id, answer: { kind: "permission", allow: true } });
        }
        await new Promise((resolve) => setImmediate(resolve));
      }
    };
    const { cards, ran } = await waits(() => h.reach(id, "one.example", "two.example"));
    expect(reasons(cards)).toEqual([expect.stringContaining("may reach one.example."), expect.stringContaining("may reach one.example, two.example.")]);
    expect(ran).toBe(1);
    expect(await waits(() => h.mode(id, "plan"))).toMatchObject({ cards: [{}], ran: 0 });
  });
  it("shows no card in plan mode, and none of this kind in a chat", async () => {
    const h = await start();
    const id = await h.work("plan");
    await h.reach(id, "one.example");
    await h.attach(id);
    expect(await h.tries(id, [curl])).toEqual({ cards: [], ran: [] });
    const chat = await h.chat();
    await h.attach(chat);
    expect((await h.tries(chat, [curl, "ls"])).cards).toMatchObject([{ title: "Let the assistant run commands in this chat?" }]);
  });
});
