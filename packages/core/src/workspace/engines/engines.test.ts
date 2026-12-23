import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CommandStatus } from "@newharness/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { startTestServer, type TestServer } from "../../../../../tests/fixtures/server.ts";
import type { TestClient } from "../../../../../tests/fixtures/client.ts";
import { createHarness } from "../../../../../tests/fixtures/harness.ts";
import { defineTool, toolDefinition } from "../../tools/tool.ts";
import type { UserSpaces } from "../../users/space.ts";
import { LocalWorkspace } from "../local.ts";
import type { CommandEngine, EnginePlace, EngineSource } from "./engine.ts";
import { Engines, enginesOf } from "./engines.ts";

const status = (engine: CommandStatus["engine"], over: Partial<CommandStatus> = {}): CommandStatus => ({ engine, reason: "", background: true, network: false, device: null, ...over });
const agent = { kind: "agent", workspaceId: "w" } as const;

/** A place that carries nothing out and writes down what it was asked. */
function madeUp<S extends CommandStatus | undefined>(name: string, now: () => S) {
  const did: string[] = [];
  const places: EnginePlace[] = [];
  let opened = 0;
  const open = (place: EnginePlace): CommandEngine => {
    const label = `${name}${++opened}`;
    places.push(place);
    did.push(`${label} opened for ${place.conversationId}`);
    return {
      status: () => now() as CommandStatus, longestMs: 1000,
      run: async (command) => { did.push(`${label} ran ${command}`); return { exitCode: 0, output: label, timedOut: false, stopped: false }; },
      background: () => [], close: async () => { await new Promise((done) => { setTimeout(done, 20); }); did.push(`${label} closed`); },
    };
  };
  return { did, places, source: { status: (): S => now(), open } satisfies EngineSource };
}

describe("the place for commands", () => {
  const names = ["runner", "sandbox", "built-in"] as const;
  it("is the first that can, in every combination", () => {
    for (let can = 0; can < 8; can++) {
      const engines = new Engines();
      const places = names.map((name, index) => madeUp(name, () => (can & (1 << index) ? status(name) : status("none", { reason: `no ${name}` }))));
      // The order is that of the places, not that in which they are made known.
      for (const index of [2, 0, 1]) engines.set(names[index] as "runner", (places[index] as (typeof places)[0]).source);
      const first = names.find((_, index) => can & (1 << index));
      expect(engines.status(null, agent), `${can}`).toEqual(first ? status(first) : status("none", { reason: "no built-in", background: false }));
      const place = { conversationId: "c" } as EnginePlace;
      if (!first) expect(() => engines.open({} as never, agent as never, place)).toThrow("Commands cannot run on this server: no built-in");
      else engines.open({} as never, agent as never, place);
      expect(places.flatMap(({ did }) => did)).toEqual(first ? [`${first}1 opened for c`] : []);
    }
  });
  it("passes over one that is not for this conversation, and tells the reason of the one that would be", () => {
    const engines = new Engines();
    expect(engines.status(null, null)).toEqual(status("none", { background: false }));
    engines.set("sandbox", { ...madeUp("s", () => undefined).source, status: () => status("none", { reason: "the kernel" }) });
    engines.set("runner", { ...madeUp("r", () => undefined).source, status: (_space, of) => (of?.kind === "agent" ? status("runner") : undefined) });
    engines.set("built-in", madeUp("b", () => undefined).source);
    expect(engines.status(null, { kind: "chat", workspaceId: null })).toMatchObject({ engine: "none", reason: "the kernel" });
    expect(engines.status(null, agent).engine).toBe("runner");
  });
  it("stays with a chosen runner that is away", () => {
    const engines = new Engines();
    engines.set("sandbox", madeUp("s", () => status("sandbox")).source);
    const away = status("runner", { device: { id: "d", name: "desk", online: false } });
    engines.set("runner", madeUp("r", () => away).source);
    expect(engines.status(null, agent)).toEqual(away);
  });
  it("is kept for each server by itself", () => {
    const [one, two] = [{}, {}] as UserSpaces[];
    expect(enginesOf({ spaces: one as UserSpaces })).toBe(enginesOf({ spaces: one as UserSpaces }));
    expect(enginesOf({ spaces: one as UserSpaces })).not.toBe(enginesOf({ spaces: two as UserSpaces }));
  });
});

describe("the commands of one conversation", () => {
  const signal = new AbortController().signal;
  function workspace() {
    const base = mkdtempSync(join(tmpdir(), "nh-place-"));
    mkdirSync(join(base, "ws"));
    const now = { status: status("sandbox") };
    const { did, source } = madeUp("place", () => now.status);
    return { now, did, workspace: new LocalWorkspace({ commands: source, of: { userId: "u", conversationId: "c", workspaceId: "w" }, spillFolder: base, roots: () => [{ inside: "/workspace", host: join(base, "ws"), writable: true }] }) };
  }
  it("follow the place from one to the next, and the old one is closed first", async () => {
    const { now, did, workspace: commands } = workspace();
    await commands.run("a", { signal });
    await commands.run("b", { signal });
    now.status = status("runner", { device: { id: "one", name: "desk", online: true } });
    expect(commands.commands.engine).toBe("runner");
    // Two at once share the new place, and neither starts before the old one has ended.
    await Promise.all([commands.run("c", { signal }), commands.run("d", { signal })]);
    // The same device under another name, or away for a moment, is the same place.
    now.status = status("runner", { device: { id: "one", name: "table", online: false } });
    await commands.run("e", { signal });
    now.status = status("runner", { device: { id: "two", name: "desk", online: true } });
    await commands.run("f", { signal });
    expect(did).toEqual([
      "place1 opened for c", "place1 ran a", "place1 ran b", "place2 opened for c", "place1 closed", "place2 ran c", "place2 ran d", "place2 ran e", "place3 opened for c", "place2 closed", "place3 ran f",
    ]);
  });
  it("end with the place, and are refused with the reason when there is none", async () => {
    const { now, did, workspace: commands } = workspace();
    await commands.run("a", { signal });
    now.status = status("none", { reason: "it was switched off" });
    await expect(commands.run("b", { signal })).rejects.toThrow("Commands cannot run on this server: it was switched off");
    await expect(commands.runInBackground("b")).rejects.toThrow("Commands cannot run on this server: it was switched off");
    expect(did).toEqual(["place1 opened for c", "place1 ran a", "place1 closed"]);
  });
  it("wait for the old place to end, also when there was none in between", async () => {
    const { now, did, workspace: commands } = workspace();
    await commands.run("a", { signal });
    now.status = status("none");
    const refused = expect(commands.run("b", { signal })).rejects.toThrow("Commands cannot run on this server");
    now.status = status("sandbox");
    await commands.run("c", { signal });
    await refused;
    expect(did.slice(-2)).toEqual(["place1 closed", "place2 ran c"]);
  });
  it("say so where nothing runs in the background", async () => {
    const { workspace: commands } = workspace();
    await expect(commands.runInBackground("a")).rejects.toThrow("Background commands do not run here.");
    expect([await commands.stopBackground("bg1"), commands.background()]).toEqual([false, []]);
  });
});

it("an argument that a tool's definition no longer has still reaches the tool", async () => {
  const seen: unknown[] = [];
  const now = z.object({ command: z.string() });
  const then = z.object({ command: z.string(), background: z.boolean().optional() });
  const make = (parameters: z.ZodType) => defineTool({ name: "run", description: "Runs.", kinds: ["chat"], parameters, accepts: then, run: async (args) => { seen.push(args); return { text: "ran", summary: "ran" }; } });
  let tool = make(then);
  let called = 0;
  const h = await createHarness(() => (called++ === 1 ? { calls: [{ name: "run", args: { command: "x", background: true } }] } : { text: "Done." }), { tools: () => [tool] });
  const { id } = h.create();
  await h.say(id, "hello");
  tool = make(now);
  expect(JSON.stringify(toolDefinition(tool))).not.toContain("background");
  await h.say(id, "go");
  expect(seen).toEqual([{ command: "x", background: true }]);
});

describe("on the server", () => {
  let server: TestServer;
  let ada: TestClient;
  let now: CommandStatus;
  const made = madeUp("s", () => now);
  beforeAll(async () => {
    server = await startTestServer();
    ada = await server.administrator();
    // In place of the command sandbox, which this computer may have or not.
    enginesOf(server.core.services).set("sandbox", made.source);
  });
  afterAll(async () => { ada.close(); await server.stop(); });
  const offered = (request = server.model.requests.at(-1)) => (request?.tools ?? []).map((tool) => tool.function.name).includes("run");
  /** What the model is offered with the first message. */
  const first = async (kind: "chat" | "agent") => {
    const workspaceId = kind === "agent" ? (await ada.call("workspaces.create", { name: "w", kind: "scratch" })).id : undefined;
    const { id } = await ada.call("conversations.create", { kind, ...(workspaceId ? { workspaceId } : {}) });
    const before = server.model.requests.length;
    await ada.say(id, "hello");
    return { id, offered: offered(server.model.requests[before]) };
  };

  it("offers commands where there is a place for them, and not where there is none", async () => {
    server.model.script = () => ({ text: "Hello." });
    for (const kind of ["chat", "agent"] as const) {
      now = status("sandbox");
      expect((await first(kind)).offered).toBe(true);
      now = status("none", { reason: "no kernel" });
      expect((await first(kind)).offered).toBe(false);
    }
  });
  it("says where commands run, or why they do not: for the server, a workspace and a conversation", async () => {
    for (const each of [status("none", { reason: "no kernel", background: false }), status("sandbox", { network: true })]) {
      now = each;
      const { id } = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
      const conversation = await ada.call("conversations.create", { kind: "agent", workspaceId: id });
      expect((await ada.call("server.info", {})).commands).toEqual(each);
      expect((await ada.call("workspaces.list", {})).find((workspace) => workspace.id === id)?.commands).toEqual(each);
      expect((await ada.call("conversations.open", { id: conversation.id })).conversation.commands).toEqual(each);
      expect(conversation.commands).toEqual(each);
    }
  });
  it("a conversation that began with commands keeps them, and is told why they do not run now", async () => {
    now = status("sandbox");
    server.model.script = () => ({ text: "Hello." });
    const { id } = await first("chat");
    now = status("none", { reason: "the machine changed" });
    let called = false;
    server.model.script = () => { if (called) return { text: "Done." }; called = true; return { calls: [{ name: "run", args: { command: "ls" } }] }; };
    const { events } = await ada.say(id, "go");
    expect(offered()).toBe(true);
    expect(events.findLast((event) => event.kind === "tool")?.body).toMatchObject({ ok: false, text: "Commands cannot run on this server: the machine changed" });
    // One that began without them does not get them by asking.
    called = false;
    const { events: others } = await ada.say((await first("chat")).id, "go");
    expect(others.findLast((event) => event.kind === "tool")?.body).toMatchObject({ ok: false, text: expect.stringContaining('There is no tool named "run"') });
  });
  it("names the hosts that commands can reach now, and none where there is no network, no list or only a chat", async () => {
    now = status("sandbox", { network: true });
    const { spaces, workspaces } = server.core.services;
    const space = spaces.get((await ada.call("server.info", {})).user.id);
    await ada.confirmed("server.updateSettings", { hostList: ["example.com"] });
    const { id: workspaceId } = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
    await ada.confirmed("workspaces.update", { id: workspaceId, hosts: ["example.com"] });
    const placeOf = async (kind: "chat" | "agent") => {
      const { id } = await ada.call("conversations.create", { kind, ...(kind === "agent" ? { workspaceId } : {}) });
      await workspaces.for(space, space.conversation(id)).run("ls", { signal: new AbortController().signal });
      const place = made.places.at(-1) as EnginePlace;
      expect(place).toMatchObject({ userId: space.id, conversationId: id, workspaceId: kind === "agent" ? workspaceId : null });
      return place;
    };
    expect((await placeOf("chat")).hosts()).toEqual([]);
    const { hosts } = await placeOf("agent");
    expect(hosts()).toEqual(["example.com"]);
    now = status("built-in");
    expect(hosts()).toEqual([]);
    now = status("sandbox", { network: true });
    await ada.confirmed("server.updateSettings", { hostList: [] });
    expect(hosts()).toEqual([]);
  });
});
