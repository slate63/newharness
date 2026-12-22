import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { summaryRequest } from "../../packages/core/src/conversation/instructions.ts";
import type { FeatureModule } from "../../packages/core/src/feature.ts";
import { featureModules } from "../../packages/core/src/features.ts";
import type { SearchAdapter } from "../../packages/core/src/online/search/adapter.ts";
import { webOn } from "../../packages/core/src/online/switch.ts";
import { type Web, webOf } from "../../packages/core/src/online/web.ts";
import type { Services } from "../../packages/core/src/server/services.ts";
import type { FindKind } from "../../packages/core/src/tools/find.ts";
import type { UserSpace } from "../../packages/core/src/users/space.ts";
import type { Params } from "../../packages/protocol/src/index.ts";
import type { ToolDefinition } from "../../packages/runtime/src/index.ts";
import { chat, start } from "../fixtures/assistant.ts";
import type { TestClient } from "../fixtures/client.ts";
import type { FakeRequest } from "../fixtures/fake-model.ts";
import type { TestServer } from "../fixtures/server.ts";

/** What a conversation without the web began with before there was any. */
const before = JSON.parse(readFileSync(join(import.meta.dirname, "../fixtures/begin-without-web.json"), "utf8")) as { instructions: Record<"chat" | "agent", string>; tools: ToolDefinition[] };
const notYet = "The administrator has not switched the web on.";
const nothing = async () => ({ text: "Nothing.", summary: "nothing" });
/** Stands in for what looks things up. It is on offer as that will be: where the web is on, and as far as the administrator lets it. */
const offers: FeatureModule = {
  name: "made web",
  create: (services) => {
    const offered = (level: "pages" | "search") => (space: UserSpace, conversation: { id: string }) => webOf(services).ready(level) && webOn(space, conversation.id);
    return {
      finds: [{ kind: "web" as FindKind, describe: "the internet, as numbered pages.", offered: offered("search"), search: nothing }],
      reads: [{ takes: (path) => path.startsWith("http"), describe: "A web page is /web/3, a link on it /web/3/12.", offered: offered("pages"), read: nothing }],
    };
  },
};
const service: SearchAdapter = { id: "wikipedia", keeps: true, host: () => "en.wikipedia.org:443", search: async () => [] };

let server: TestServer;
let ada: TestClient;
let services: Services;
let web: Web;
let space: UserSpace;
beforeEach(async () => {
  ({ server, ada } = await start({ features: [...featureModules, offers] }));
  services = server.core.services;
  web = webOf(services);
  web.adapters = [service];
  web.guard = {};
  space = services.spaces.get((await ada.call("server.info", {})).user.id);
});
const level = (change: Params<"web.saveSettings">) => ada.confirmed("web.saveSettings", change);
const pages = () => level({ provider: "none", pages: true });
const search = () => level({ provider: "wikipedia" });
const turn = (id: string, on: boolean) => ada.call("conversations.update", { id, web: on });
const last = () => server.model.requests.at(-1) as FakeRequest;
const system = (request: FakeRequest) => String(request.messages[0]?.content);
const seesPages = (request: FakeRequest) => JSON.stringify(request.tools).includes("/web/3");
const path = (id: string) => space.storeFor(id).path(id);
const begun = (id: string) => path(id).flatMap((event) => (event.kind === "prefix" ? [event.body.reason] : []));
const told = (id: string) => path(id).flatMap((event) => (event.kind === "notice" ? [[event.body.label, event.body.text]] : []));
const workspace = async () => (await ada.call("workspaces.create", { name: "Work", kind: "scratch" })).id;
const off = ["web-off", "The user has switched the web off here."], on = ["web-on", "The user has switched the web on again."];

describe("the switch for the web in a conversation", () => {
  it("cannot be turned on before the administrator has allowed the web", async () => {
    const id = await chat(ada);
    const workspaceId = await workspace();
    const job = { prompt: "go", workspaceId, mode: "ask" as const };
    const schedule = { ...job, name: "Daily", enabled: false, cron: "0 4 * * *", timeZone: "UTC" };
    const refused = { code: "refused", message: notYet };
    for (const missing of ["level", "guard"]) {
      if (missing === "guard") { await pages(); web.guard = undefined; }
      await expect(ada.call("conversations.create", { kind: "chat", web: true }), missing).rejects.toMatchObject(refused);
      await expect(turn(id, true), missing).rejects.toMatchObject(refused);
      await expect(ada.call("jobs.create", { ...job, web: true }), missing).rejects.toMatchObject(refused);
      await expect(ada.call("schedules.save", { ...schedule, web: true }), missing).rejects.toMatchObject(refused);
    }
    expect((await ada.call("conversations.open", { id })).conversation.web).toBeUndefined();
    expect([await ada.call("conversations.list", {}), await ada.call("jobs.list", {}), await ada.call("schedules.list", {})].map((list) => list.length)).toEqual([1, 0, 0]);
    // Turning it off needs nobody.
    expect((await turn(id, false)).web).toBe("off");
    expect((await ada.call("conversations.create", { kind: "chat", web: false })).web).toBe("off");
  });

  it("leaves a conversation without the web exactly as it was", async () => {
    await search();
    const ids = { chat: await chat(ada), agent: (await ada.call("conversations.create", { kind: "agent", workspaceId: await workspace() })).id };
    for (const kind of ["chat", "agent"] as const) {
      await ada.say(ids[kind], "hello");
      expect(system(last()).split("\n\n# ")[0], kind).toBe(before.instructions[kind]);
      expect(last().tools?.filter((tool) => ["read", "find"].includes(tool.function.name)), kind).toEqual(before.tools);
      expect(webOn(space, ids[kind])).toBe(false);
    }
  });

  it("tells the model how to use what there is: searching, or only opening pages", async () => {
    const line = "- You have no web access unless a tool gives it to you.";
    await search();
    const { id, web: value } = await ada.call("conversations.create", { kind: "chat", web: true });
    expect(value).toBe("on");
    await ada.say(id, "hello");
    expect(system(last()).split("\n\n# ")[0]).toBe(before.instructions.chat.replace(line, "- Look up recent or uncertain facts with find, kind web. After a statement from a page put its number, like [3]. Never write an address you were not given."));
    await pages();
    await ada.say((await ada.call("conversations.create", { kind: "chat", web: true })).id, "hello");
    expect(system(last()).split("\n\n# ")[0]).toBe(before.instructions.chat.replace(line, "- When the user names a web page, open it with read. After a statement from a page put its number, like [3]. Never write an address you were not given."));
    // Another level is no reason to begin anew.
    await ada.say(id, "and now?");
    await search();
    await ada.say(id, "and now?");
    expect(begun(id)).toEqual(["start"]);
  });

  it("builds the beginning of a conversation anew once, at the next message", async () => {
    await search();
    const id = await chat(ada);
    await ada.say(id, "one");
    const early = path(id).findLast((event) => event.kind === "assistant")?.id as string;
    expect((await turn(id, true)).web).toBe("on");
    expect([begun(id), told(id)]).toEqual([["start"], []]);
    await ada.say(id, "two");
    expect([begun(id), seesPages(last())]).toEqual([["start", "tools"], true]);
    expect(JSON.stringify(last().messages)).toContain("one");
    await ada.say(id, "three");
    expect(begun(id)).toEqual(["start", "tools"]);
    // A branch that leaves before that has the old beginning still.
    await ada.say(id, "two, but otherwise", { parentId: early });
    expect([begun(id), seesPages(last())]).toEqual([["start", "tools"], true]);
    expect(space.storeFor(id).events(id).filter((event) => event.kind === "prefix" && event.body.reason === "tools")).toHaveLength(2);
    expect(told(id)).toEqual([]);
  });

  it("counts a message that holds only a file as a message", async () => {
    await search();
    const id = await chat(ada);
    await ada.say(id, "one");
    await turn(id, true);
    const file = JSON.parse((await ada.http("POST", `/api/upload?conversation=${id}&name=notes.txt`, "words")).body) as { id: string };
    await ada.say(id, "", { attachments: [file.id] });
    expect(begun(id)).toEqual(["start", "tools"]);
  });

  it("changes nothing when it is turned on and off again before the next message", async () => {
    await search();
    const id = await chat(ada);
    await ada.say(id, "one");
    await turn(id, true);
    await turn(id, false);
    await ada.say(id, "two");
    expect([begun(id), told(id), seesPages(last())]).toEqual([["start"], [], false]);
  });

  it("does not build anew for a model that cannot call tools", async () => {
    await search();
    const id = await chat(ada);
    await ada.say(id, "one");
    services.connections.updateModel(space.id, space.conversation(id).model, { tools: false });
    await turn(id, true);
    await ada.say(id, "two");
    expect(begun(id)).toEqual(["start"]);
  });

  it("tells a model that knows of the web when it is switched off and on again, and keeps its beginning", async () => {
    await search();
    const { id } = await ada.call("conversations.create", { kind: "chat", web: true });
    await turn(id, false);
    await turn(id, true);
    expect(path(id)).toEqual([]);
    await ada.say(id, "one");
    await turn(id, false);
    await turn(id, false);
    expect(told(id)).toEqual([off]);
    await ada.say(id, "two");
    expect(JSON.stringify(last().messages)).toContain(`<notice>${off[1]}</notice>`);
    expect(seesPages(last())).toBe(true);
    await turn(id, true);
    await ada.say(id, "three");
    expect([begun(id), told(id)]).toEqual([["start"], [off, on]]);
  });

  it("takes back what it said when the beginning was built without the web meanwhile", async () => {
    await search();
    const { id } = await ada.call("conversations.create", { kind: "chat", web: true });
    await ada.say(id, "one");
    await turn(id, false);
    await ada.call("settings.update", { instructions: "Be brief." });
    await ada.say(id, "two");
    expect(seesPages(last())).toBe(false);
    await turn(id, true);
    await ada.say(id, "three");
    expect([begun(id), told(id)]).toEqual([["start", "instructions", "tools"], [off, on]]);
  });

  it("does not leave it believing the web is on when the switch goes back before the next message", async () => {
    await search();
    const { id } = await ada.call("conversations.create", { kind: "chat", web: true });
    await ada.say(id, "one");
    await turn(id, false);
    await ada.call("settings.update", { instructions: "Be brief." });
    await ada.say(id, "two");
    await turn(id, true);
    await turn(id, false);
    await ada.say(id, "three");
    expect([begun(id), told(id), seesPages(last())]).toEqual([["start", "instructions"], [off, on, off], false]);
  });

  it("tells it on another branch too", async () => {
    await search();
    const { id } = await ada.call("conversations.create", { kind: "chat", web: true });
    await ada.say(id, "one");
    const early = path(id).findLast((event) => event.kind === "assistant")?.id as string;
    await ada.say(id, "two");
    await turn(id, false);
    await ada.say(id, "two, but otherwise", { parentId: early });
    expect(told(id)).toEqual([off]);
  });

  it("begins new chats with the web only for a person who chose that, and never one that leaves no trace", async () => {
    await search();
    expect((await ada.call("settings.get", {})).web).toEqual({ inNewChats: null, askBeforeResearch: true });
    const fresh = async (more: Partial<Params<"conversations.create">> = {}) => (await ada.call("conversations.create", { kind: "chat", ...more })).web;
    expect(await fresh()).toBeUndefined();
    await ada.call("settings.update", { web: { inNewChats: false, askBeforeResearch: true } });
    expect(await fresh()).toBeUndefined();
    await ada.call("settings.update", { web: { inNewChats: true, askBeforeResearch: true } });
    await ada.call("settings.update", { theme: "dark" });
    expect([await fresh(), await fresh({ web: false }), await fresh({ incognito: true }), await fresh({ incognito: true, web: true })]).toEqual(["on", "off", undefined, "on"]);
    const id = await chat(ada);
    await ada.say(id, "hello");
    const agent = await ada.call("conversations.continueAsAgent", { id, workspaceId: await workspace() });
    expect(agent.web).toBe("on");
    await level({ provider: "none", pages: false });
    expect(await fresh()).toBeUndefined();
  });

  it("holds for a helper as it is in the conversation it works for", async () => {
    await search();
    const { id } = await ada.call("conversations.create", { kind: "agent", workspaceId: await workspace(), web: true });
    const seen: unknown[] = [];
    server.model.script = (request) => {
      const text = JSON.stringify(request.messages);
      if (!text.includes("You are a scout.")) return text.includes('"role":"tool"') ? { text: "Done." } : { calls: [{ name: "delegate", args: { tasks: [{ id: "a", helper: "scout", task: "look" }] } }] };
      const child = space.conversations.all().find((entry) => entry.parentId === id)?.id as string;
      seen.push(seesPages(request), system(request).includes("kind web"), webOn(space, child));
      space.conversations.update(id, { web: "off" });
      seen.push(webOn(space, child));
      return { text: "Report." };
    };
    await ada.say(id, "go");
    expect(seen).toEqual([true, true, true, false]);
  });

  it("goes along to a copy of the conversation, without what was agreed to", async () => {
    await search();
    const { id } = await ada.call("conversations.create", { kind: "chat", web: true });
    await ada.say(id, "hello");
    space.conversations.update(id, { consents: ["web:searches"] });
    const fork = await ada.call("conversations.fork", { id });
    expect(space.conversation(fork.id)).toMatchObject({ web: "on", consents: [] });
    const plain = await chat(ada);
    await ada.say(plain, "hello");
    expect("web" in space.conversation((await ada.call("conversations.fork", { id: plain })).id)).toBe(false);
  });

  it("asks a summary to keep the numbers of pages", () => { expect(summaryRequest).toContain("the numbers of web pages, like [3]"); });
});

describe("the web in work that runs by itself", () => {
  const work = async () => ({ prompt: "go", workspaceId: await workspace(), mode: "ask" as const });
  const finished = (id: string) => expect.poll(async () => (await ada.call("jobs.list", {})).find((job) => job.id === id)?.state, { timeout: 10_000 }).toBe("finished");
  const of = (job: { conversationId: string }) => space.conversation(job.conversationId);

  it("is used by a job only when that was chosen, and then searches without asking", async () => {
    await search();
    await ada.call("settings.update", { web: { inNewChats: true, askBeforeResearch: true } });
    const input = await work();
    const plain = await ada.call("jobs.create", input);
    expect([plain.web, of(plain).web, of(plain).consents]).toEqual([undefined, undefined, []]);
    const job = await ada.call("jobs.create", { ...input, web: true });
    expect([job.web, of(job).web, of(job).consents]).toEqual([true, "on", ["web:searches"]]);
    const asks = services.jobs.create(space, { ...input, web: true, searchesAsk: true });
    expect([asks.web, of(asks).web, of(asks).consents]).toEqual([true, "on", []]);
    for (const { id } of [plain, job]) await finished(id);
    expect(server.model.requests.slice(0, 2).map(seesPages)).toEqual([false, true]);
  });

  it("is handed by a schedule to each of its jobs, and stays when something else of it is changed", async () => {
    await search();
    const input = { ...(await work()), name: "Daily", enabled: false, cron: "0 4 * * *", timeZone: "UTC" };
    const plain = await ada.call("schedules.save", input);
    expect([plain.web, of(await ada.call("schedules.runNow", { id: plain.id })).web]).toEqual([undefined, undefined]);
    const { id } = await ada.call("schedules.save", { ...input, web: true });
    // This is how a page of an older version switches one on.
    expect(await ada.call("schedules.save", { ...input, id, enabled: true })).toMatchObject({ web: true, enabled: true });
    const job = await ada.call("schedules.runNow", { id });
    expect([job.web, of(job).web, of(job).consents]).toEqual([true, "on", ["web:searches"]]);
    // Without the administrator's yes it still runs, and has no web.
    await level({ provider: "none", pages: false });
    const later = await ada.call("schedules.runNow", { id });
    await finished(later.id);
    expect(seesPages(last())).toBe(false);
    expect((await ada.call("schedules.save", { ...input, id, web: false })).web).toBe(false);
  });
});
