/**
 * A real server or core with its database.
 * @module-tag slow
 */
import { zipSync, strToU8 } from "../../../packages/core/node_modules/fflate/esm/browser.js";
import { afterEach, describe, expect, it } from "vitest";
import { methods, type MethodName } from "../../../packages/protocol/src/index.ts";
import { TestClient } from "../../fixtures/client.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";
import { offeredDir } from "./isolation-areas/folders.ts";
import { areas, joinAreas, type IsolationArea, thingsMade } from "./isolation-areas/index.ts";

const running: TestServer[] = [];
afterEach(async () => { await Promise.all(running.splice(0).map((server) => server.stop())); });
async function twoPeople(options?: Parameters<typeof startTestServer>[0]) {
  const server = await startTestServer(options);
  running.push(server);
  const ada = await server.administrator();
  const { code } = await ada.confirmed("users.invite", { role: "member" });
  const bob = new TestClient(server.port);
  await bob.signIn("invitation", { code, username: "bob", password: bob.password });
  await bob.connect();
  return { server, ada, bob };
}
const upload = async (client: TestClient, path: string, body: string | Buffer) => JSON.parse((await client.http("POST", path, body)).body) as { id: string; stagingId: string };

describe("U1: one person can reach nothing of another's by calling the protocol directly", () => {
  it("for every method there is", async () => {
    const { ada, bob, server } = await twoPeople({ env: { NH_OFFERED_DIR: offeredDir() }, script: (r) => (r.messages.at(-1)?.role === "tool" ? { text: "private zanzibar reply" } : JSON.stringify(r.messages).includes("write a file") ? { calls: [{ name: "write", args: { path: "zanzibar.txt", content: "zanzibar file" } }] } : JSON.stringify(r.messages).includes("make a page") ? { calls: [{ name: "panel", args: { action: "create", type: "markdown", title: "Zanzibar", content: "zanzibar page" } }] } : { text: "private zanzibar reply" }) });
    // Everything a person can own.
    const project = await ada.call("projects.create", { name: "Zanzibar" });
    const file = await upload(ada, `/api/project-file?project=${project.id}&name=z.md`, "zanzibar file");
    const workspace = await ada.call("workspaces.create", { name: "Zanzibar", kind: "scratch" });
    const { id: conversationId } = await ada.call("conversations.create", { kind: "chat", projectId: project.id });
    const attachment = await upload(ada, `/api/upload?conversation=${conversationId}&name=z.txt`, "zanzibar note");
    const view = await ada.say(conversationId, "make a page about zanzibar");
    const eventId = view.events.find((event) => event.kind === "user")?.id as string;
    const [item] = await ada.call("panel.list", { conversationId });
    const memory = await ada.call("memory.add", { text: "The user loves zanzibar." });
    const connection = await ada.confirmed("models.saveConnection", { name: "Z", kind: "openai", address: "http://127.0.0.1:9", scope: "personal", enabled: true, allowPrivate: true });
    const connector = await ada.confirmed("connectors.save", { name: "Z", scope: "personal", transport: { type: "remote", url: "https://zanzibar.example/mcp", headers: {}, secretHeaders: [], clientId: "" } });
    const scan = await upload(ada, "/api/skill?name=zan.zip", Buffer.from(zipSync({ "zan/SKILL.md": strToU8("---\nname: zan\ndescription: zanzibar\n---\nx") })));
    const staged = await upload(ada, "/api/skill?name=zan2.zip", Buffer.from(zipSync({ "zan2/SKILL.md": strToU8("---\nname: zan2\ndescription: zanzibar\n---\nx") })));
    const skill = await ada.confirmed("skills.install", { stagingId: scan.stagingId });
    const schedule = await ada.call("schedules.save", { name: "Z", prompt: "zanzibar", workspaceId: workspace.id, mode: "ask", enabled: false, cron: "0 0 1 1 *", timeZone: "UTC" });
    const job = await ada.call("jobs.create", { prompt: "zanzibar job", workspaceId: workspace.id, mode: "ask" });
    const [session] = await ada.call("account.sessions", {});
    const adasKey = await ada.confirmed("apiKeys.create", { name: "Zanzibar", access: "change" });
    const { ticket } = await ada.call("conversations.export", { id: conversationId, format: "json" });
    const adaId = (await ada.call("server.info", {})).user.id;
    const made = thingsMade({
      user: adaId, project: project.id, projectFile: file.id, workspace: workspace.id, conversation: conversationId, attachment: attachment.id, event: eventId, item: item?.id, memory: memory.id,
      modelConnection: connection.id, connector: connector.id, skill: skill.id, schedule: schedule.id, job: job.id, session: session?.id, apiKey: adasKey.id,
    });
    for (const area of Object.values(areas)) await area.own(ada, made, server);

    const id = conversationId;
    const coreAttacks: Partial<Record<MethodName, object>> = {
      "account.revokeSession": { id: session?.id }, "apiKeys.remove": { id: adasKey.id }, "models.deleteConnection": { id: connection.id }, "models.refresh": { id: connection.id }, "models.checkLengths": { id: connection.id }, "models.probe": { connectionId: connection.id, model: "x" }, "models.updateModel": { ref: { connectionId: connection.id, model: "x" }, hidden: true },
      "models.saveConnection": { id: connection.id, name: "Z", kind: "openai", address: "http://127.0.0.1:9", scope: "personal", enabled: true },
      "conversations.open": { id }, "conversations.update": { id, title: "x" }, "conversations.delete": { id }, "conversations.send": { id, text: "hi" }, "conversations.unsend": { id, eventId }, "conversations.fork": { id }, "conversations.regenerate": { id, eventId }, "conversations.selectBranch": { id, eventId }, "conversations.stop": { id }, "conversations.setGoal": { id, goal: "zanzibar" }, "conversations.openHelper": { id, callId: "x", taskId: "x" }, "conversations.stopHelper": { id, callId: "x", taskId: "x" }, "conversations.compact": { id },
      "conversations.answer": { id, requestId: "x", answer: { kind: "question", text: "x" } }, "conversations.export": { id, format: "json" }, "conversations.performance": { id }, "conversations.contextLists": { id }, "conversations.dismissSkill": { id, skillId: skill.id }, "conversations.stopBackground": { id, handle: "bg1" }, "conversations.approvePlan": { id, mode: "ask" },
      "conversations.continueAsAgent": { id, workspaceId: workspace.id }, "conversations.create": { kind: "chat", projectId: project.id },
      "skills.contents": { id: skill.id }, "skills.stagedFile": { stagingId: staged.stagingId, path: "SKILL.md" }, "skills.stageDraft": { conversationId: id, path: "/workspace" }, "skills.install": { stagingId: staged.stagingId }, "skills.update": { id: skill.id, pinned: true }, "skills.uninstall": { id: skill.id }, "permissions.removeRule": { id: "x" },
      "projects.update": { id: project.id, name: "x" }, "projects.delete": { id: project.id, conversations: true }, "projects.removeFile": { id: project.id, fileId: file.id }, "projects.downloadFile": { id: project.id, fileId: file.id }, "attachments.remove": { conversationId: id, id: attachment.id },
      "panel.list": { conversationId: id }, "panel.content": { conversationId: id, id: item?.id }, "panel.frame": { conversationId: id, id: item?.id, theme: "light" }, "panel.restore": { conversationId: id, id: item?.id, version: 1 }, "panel.download": { conversationId: id, id: item?.id },
      "memory.edit": { id: memory.id, text: "x" }, "memory.delete": { id: memory.id }, "memory.decide": { id: "x", accept: true },
      "connectors.save": { id: connector.id, name: "Z", scope: "personal", transport: connector.transport }, "connectors.delete": { id: connector.id }, "connectors.setValues": { id: connector.id, values: {} }, "connectors.enable": { id: connector.id, enabled: true }, "connectors.consent": { id: connector.id, consent: connector.consent },
      "connectors.allowHost": { id: connector.id, host: "x" }, "connectors.restart": { id: connector.id }, "connectors.setTool": { id: connector.id, tool: "x", setting: "block" }, "connectors.setAlwaysLoad": { id: connector.id, alwaysLoad: true }, "connectors.signIn": { id: connector.id }, "connectors.signOut": { id: connector.id },
      "connectors.resources": { id: connector.id }, "connectors.attachResource": { id: connector.id, uri: "x", conversationId: id },
      "workspaces.update": { id: workspace.id, name: "x" }, "workspaces.instructions": { id: workspace.id }, "workspaces.git": { id: workspace.id, action: "fetch" }, "workspaces.branches": { id: workspace.id }, "workspaces.switchBranch": { id: workspace.id, branch: "x" }, "workspaces.files": { id: workspace.id, path: "" }, "workspaces.file": { id: workspace.id, path: "x" }, "workspaces.findFiles": { id: workspace.id, query: "" }, "workspaces.download": { id: workspace.id }, "workspaces.delete": { id: workspace.id },
      "changes.list": { conversationId: id }, "changes.revert": { conversationId: id, path: "x" }, "changes.rewind": { conversationId: id, eventId, what: "conversation" },
      "jobs.create": { prompt: "x", workspaceId: workspace.id, mode: "ask" }, "jobs.pause": { id: job.id }, "jobs.resume": { id: job.id }, "jobs.cancel": { id: job.id }, "jobs.setMode": { id: job.id, mode: "plan" }, "jobs.move": { id: job.id, position: 1 }, "jobs.delete": { id: job.id }, "jobs.follow": { id: job.id, afterSeq: -1 },
      "schedules.save": { name: "x", prompt: "x", workspaceId: workspace.id, mode: "ask", enabled: false, cron: "0 0 * * *", timeZone: "UTC" }, "schedules.delete": { id: schedule.id }, "schedules.runNow": { id: schedule.id },
      // Administration, refused to a member whatever the parameters.
      "server.update": { checkNow: true }, "server.diagnostics": {}, "server.settings": {}, "server.updateSettings": { offline: true }, "server.audit": {}, "models.setRoles": { main: null },
      "users.list": {}, "users.create": { username: "eve", password: "long enough password", role: "administrator" }, "users.invite": { role: "administrator" }, "users.invitations": {}, "users.withdrawInvitation": { id: "x" }, "users.update": { id: adaId, disabled: true }, "users.resetCode": { id: adaId }, "users.removeSecondFactor": { id: adaId }, "users.endSessions": { id: adaId }, "users.delete": { id: adaId, username: "ada" },
    };
    /** Methods that name nothing of anyone's: they answer only about the caller, or about what everyone shares. */
    const coreOwnOnly: MethodName[] = [
      "server.info", "setup.status", "account.sessions", "account.changePassword", "account.startSecondFactor", "account.finishSecondFactor", "account.removeSecondFactor", "account.export", "account.deleteEverything", "apiKeys.list", "apiKeys.create", "account.storage", "settings.get", "settings.update", "privacy.log", "models.connections", "models.roles",
      "conversations.list", "conversations.close", "conversations.closeHelper", "search", "skills.list", "skills.create", "skills.discard", "permissions.rules", "projects.list", "projects.create", "memory.list", "memory.add", "memory.forgetEverything", "memory.proposals", "connectors.list", "connectors.readConfig",
      "workspaces.list", "workspaces.hostChoices", "jobs.list", "schedules.list",
    ];
    const { attacks, ownOnly } = joinAreas({ core: { own: async () => {}, attacks: () => coreAttacks, ownOnly: coreOwnOnly }, ...areas }, made);
    expect(new Set([...Object.keys(attacks), ...ownOnly])).toEqual(new Set(Object.keys(methods)));
    const seen = bob.events.length;
    for (const [method, params] of Object.entries(attacks)) {
      const outcome = await bob.raw(method, params, { password: bob.password }).then((result) => `ANSWERED ${JSON.stringify(result)}`, (error: Error & { code?: string }) => error.code);
      expect(["not-found", "refused", "invalid", "conflict"], `${method}: ${outcome}`).toContain(outcome);
    }
    for (const method of ownOnly.filter((name) => /list$|^search$|proposals|rules|connections|privacy|sessions|exportSizes|^factory\./.test(name))) {
      expect(JSON.stringify(await bob.raw(method, method === "search" ? { query: "zanzibar" } : {})), method).not.toMatch(/zanzibar/i);
    }
    // A list that can be asked for one line of Ada's does not say that there is one.
    await expect(bob.call("factory.orders", { lineId: made.line })).rejects.toMatchObject({ code: "not-found" });
    // Bob's own workspace does not run its commands on a computer that Ada did not open.
    const own = await bob.call("workspaces.create", { name: "Mine", kind: "scratch" });
    await expect(bob.call("workspaces.update", { id: own.id, commandsOn: made.device })).rejects.toMatchObject({ code: "not-found" });
    expect((await bob.call("workspaces.list", {}))[0]?.commandsOn ?? null).toBeNull();
    // Neither does his own MCP server run there.
    server.core.services.features.add("personal-connectors");
    const program = await bob.confirmed("connectors.save", { name: "Mine", scope: "personal", transport: { type: "program", command: "node", args: ["x.js"], environment: {}, secretEnvironment: [] } });
    await expect(bob.call("connectors.runOn", { id: program.id, device: made.device ?? "" })).rejects.toMatchObject({ code: "not-found" });
    expect((await bob.call("connectors.list", {})).find((each) => each.id === program.id)?.runsOn).toBe("server");
    // The same with an API key of Bob's.
    const { key } = await bob.confirmed("apiKeys.create", { name: "k", access: "change" });
    for (const [method, params] of Object.entries(attacks)) {
      const answer = await fetch(`http://localhost:${server.port}/api/v1/${method}`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ params, confirm: { password: bob.password } }) });
      expect([400, 403, 404, 409], `${method}: ${await answer.text()}`).toContain(answer.status);
    }
    for (const path of [`/api/upload?conversation=${id}&name=x`, `/api/project-file?project=${project.id}&name=x`]) expect((await bob.http("POST", path, "x")).status, path).toBe(400);
    expect((await bob.http("GET", `/api/download/${ticket}`)).status).toBe(404);
    // Nothing of Ada's reached Bob's open connection, and nothing Bob did changed Ada's.
    await ada.say(id, "more zanzibar");
    expect(JSON.stringify(bob.events.slice(seen))).not.toMatch(/zanzibar/i);
    expect((await ada.call("projects.list", {}))[0]?.name).toBe("Zanzibar");
    expect((await ada.call("workspaces.list", {}))[0]?.name).toBe("Zanzibar");
    expect(await ada.call("memory.list", {})).toHaveLength(1);
    expect(server.log.filter((line) => /Error/.test(line))).toEqual([]);
  }, 60_000);
});

describe("the lists of the areas", () => {
  const area = (part: Partial<IsolationArea>): IsolationArea => ({ own: async () => {}, attacks: () => ({}), ownOnly: [], ...part });
  it("are joined, and an attack names what the area made", async () => {
    const made = thingsMade({ project: "p1" });
    const one = area({ own: async (_ada, things) => { things.page = "g1"; }, attacks: (things) => ({ "projects.delete": { id: things.project, page: things.page } }) });
    await one.own(undefined as never, made, undefined as never);
    expect(joinAreas({ one, two: area({ ownOnly: ["projects.list"] }) }, made)).toEqual({ attacks: { "projects.delete": { id: "p1", page: "g1" } }, ownOnly: ["projects.list"] });
  });
  it("cannot name a method twice, because one entry would hide the other", () => {
    const attacks = () => ({ "projects.delete": { id: "x" } });
    expect(() => joinAreas({ one: area({ attacks }), two: area({ attacks }) }, thingsMade({}))).toThrow(/projects\.delete.*one.*two/);
    expect(() => joinAreas({ one: area({ attacks }), two: area({ ownOnly: ["projects.delete"] }) }, thingsMade({}))).toThrow(/projects\.delete.*one.*two/);
  });
  it("cannot attack a thing nobody made, because a missing id is refused for the wrong reason", async () => {
    const made = thingsMade({ project: "p1" });
    expect(() => made.page).toThrow(/page/);
    expect(() => thingsMade({ item: undefined })).toThrow(/item/);
    expect(() => { made.project = "p2"; }).toThrow(/project/);
    expect(made.project).toBe("p1");
  });
});

describe("helpers at work", () => {
  it("can be looked at and stopped only by the person they work for", async () => {
    const { ada, bob, server } = await twoPeople({
      script: (r) => (r.messages.some((message) => message.role === "user" && JSON.stringify(message.content).includes("[zanzibar]")) ? { text: "zanzibar ".repeat(2000), delayMs: 20 } : r.messages.at(-1)?.role === "tool" ? { text: "Over." } : { calls: [{ name: "delegate", args: { tasks: [{ id: "part", helper: "scout", task: "[zanzibar]" }] } }] }),
    });
    const workspace = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
    const { id } = await ada.call("conversations.create", { kind: "agent", workspaceId: workspace.id });
    await ada.call("conversations.send", { id, text: "go" });
    const now = async () => (await ada.call("conversations.open", { id })).helpers;
    await expect.poll(async () => (await now())?.tasks[0]?.now?.what, { timeout: 30_000 }).toBe("writing");
    const helper = { id, callId: (await now())?.callId as string, taskId: "part" };
    const his = await bob.call("conversations.create", { kind: "chat" });
    const { key } = await bob.confirmed("apiKeys.create", { name: "k", access: "change" });
    const seen = bob.events.length;
    for (const method of ["conversations.openHelper", "conversations.stopHelper"] as const) {
      for (const params of [helper, { ...helper, id: his.id }]) {
        await expect(bob.call(method, params)).rejects.toMatchObject({ code: "not-found" });
        expect((await fetch(`http://localhost:${server.port}/api/v1/${method}`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ params }) })).status).toBe(404);
      }
    }
    await ada.call("conversations.openHelper", helper);
    await expect.poll(() => ada.events.filter((event) => event.type === "conversation.helper-work").length, { timeout: 10_000 }).toBeGreaterThan(1);
    expect(bob.events.slice(seen).filter((event) => event.type.startsWith("conversation.helper"))).toEqual([]);
    expect(JSON.stringify(bob.events)).not.toMatch(/zanzibar/i);
    expect((await now())?.tasks[0]?.state).toBe("running");
    // A key for reading only may look but not stop.
    const reading = await ada.confirmed("apiKeys.create", { name: "r", access: "read" });
    const ask = async (method: string) => (await fetch(`http://localhost:${server.port}/api/v1/${method}`, { method: "POST", headers: { authorization: `Bearer ${reading.key}` }, body: JSON.stringify({ params: helper }) })).status;
    expect([await ask("conversations.openHelper"), await ask("conversations.stopHelper")]).toEqual([200, 403]);
    await ada.call("conversations.stopHelper", helper);
    expect((await ada.settled(id)).events.at(-1)).toMatchObject({ body: { text: "Over." } });
  }, 60_000);
});

describe("U5: a member cannot reach the operator's network", () => {
  it("through a model connection, a connector or a clone", async () => {
    const { bob } = await twoPeople();
    for (const address of ["http://127.0.0.1:1", "http://192.168.1.1", "http://router.local", "http://169.254.169.254"]) {
      await expect(bob.confirmed("models.saveConnection", { name: "x", kind: "openai", address, scope: "personal", enabled: true, allowPrivate: true }), address).rejects.toThrow(/private|list/);
      const saved = await bob.confirmed("connectors.save", { name: `c-${address.replace(/\W+/g, "-")}`, scope: "personal", transport: { type: "remote", url: `${address}/mcp`, headers: {}, secretHeaders: [], clientId: "" } });
      await bob.confirmed("connectors.enable", { id: saved.id, enabled: true });
      await expect(bob.confirmed("connectors.consent", { id: saved.id, consent: saved.consent }), address).rejects.toThrow(/list of hosts/);
    }
    await expect(bob.confirmed("models.saveConnection", { name: "x", kind: "openai", address: "https://api.example.com", scope: "personal", enabled: true })).rejects.toThrow(/list of hosts/);
  });
});

describe("U6: sharing one model", () => {
  it("a heavy user's jobs do not hold up another person's chat, and the slot is cleared between people", async () => {
    const { server, ada, bob } = await twoPeople();
    let erased = 0, begun = 0;
    const fetch = server.model.fetch;
    Object.assign(server.model, { fetch: ((url: string, init: never) => { if (url.includes("/slots/")) erased++; return fetch(url, init); }) as typeof fetch });
    server.model.script = (request) => {
      if (JSON.stringify(request.messages).includes("quick question")) return { text: "Quick answer." };
      begun++;
      return { text: "word ".repeat(40), delayMs: 40 };
    };
    const workspace = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
    for (let index = 0; index < 6; index++) await ada.call("jobs.create", { prompt: `long job ${index}`, workspaceId: workspace.id, mode: "ask" });
    await expect.poll(async () => (await ada.call("jobs.list", {})).some((job) => job.state === "running")).toBe(true);
    // A job is running before it reaches the model. Whoever comes first there finds nothing to clear.
    await expect.poll(() => begun).toBeGreaterThan(0);
    const { id } = await bob.call("conversations.create", { kind: "chat" });
    const view = await bob.say(id, "quick question");
    expect(view.events.at(-1)).toMatchObject({ body: { text: "Quick answer." } });
    const waiting = (await ada.call("jobs.list", {})).filter((job) => job.state === "queued" || job.state === "running").length;
    expect(waiting).toBeGreaterThanOrEqual(4);
    expect(erased).toBeGreaterThan(0);
    for (const job of await ada.call("jobs.list", {})) await ada.call("jobs.cancel", { id: job.id }).catch(() => undefined);
  }, 60_000);
});

describe("administration", () => {
  it("disabling ends sessions at once; the last administrator cannot be removed; deleting leaves nothing", async () => {
    const { server, ada, bob } = await twoPeople();
    const { id } = await bob.call("conversations.create", { kind: "chat" });
    await bob.say(id, "bob's zanzibar");
    const people = await ada.call("users.list", {});
    const adaId = people.find((user) => user.username === "ada")?.id as string;
    const bobId = people.find((user) => user.username === "bob")?.id as string;
    expect(JSON.stringify(people)).not.toContain("zanzibar");
    await expect(ada.confirmed("users.update", { id: adaId, role: "member" })).rejects.toThrow(/only administrator/);
    await ada.confirmed("users.update", { id: bobId, disabled: true });
    await expect.poll(() => bob.closeCode).toBe(4401);
    expect((await new TestClient(server.port).signIn("signin", { username: "bob", password: bob.password })).state).toBe("signed-out");
    await ada.confirmed("users.delete", { id: bobId, username: "bob" });
    const { readdirSync } = await import("node:fs");
    expect(readdirSync(server.dir, { recursive: true }).filter((file) => String(file).includes(bobId))).toEqual([]);
    expect((await ada.call("server.audit", {})).some((entry) => entry.detail === "bob" && /deleted an account/.test(entry.action))).toBe(true);
  });
  it("deleting someone with a running job and queued ones starts none of them and leaves nothing", async () => {
    const { server, ada, bob } = await twoPeople();
    server.model.script = () => ({ text: "word ".repeat(200), delayMs: 30 });
    const workspace = await bob.call("workspaces.create", { name: "w", kind: "scratch" });
    for (let index = 0; index < 3; index++) await bob.call("jobs.create", { prompt: `job ${index}`, workspaceId: workspace.id, mode: "ask" });
    await expect.poll(async () => (await bob.call("jobs.list", {})).some((job) => job.state === "running")).toBe(true);
    const bobId = (await bob.call("server.info", {})).user.id;
    const { db, spaces } = server.core.services;
    const schemas = () => db.all("SELECT nspname FROM pg_namespace WHERE nspname LIKE ?", `%user_${bobId}`);
    expect(schemas()).toHaveLength(1);
    const loose: unknown[] = [];
    const catchLoose = (error: unknown) => { loose.push(error); };
    process.on("unhandledRejection", catchLoose);
    const starting: string[] = [];
    const recorded = server.core.services.bus.toUser.bind(server.core.services.bus);
    server.core.services.bus.toUser = (userId, event) => { if (event.type === "job.changed" && event.job.state === "running") starting.push(event.job.prompt); recorded(userId, event); };
    await ada.confirmed("users.delete", { id: bobId, username: "bob" });
    await new Promise((resolve) => { setTimeout(resolve, 500); });
    process.off("unhandledRejection", catchLoose);
    expect(loose).toEqual([]);
    expect(starting).toEqual([]);
    expect(schemas()).toEqual([]);
    expect(() => spaces.get(bobId)).toThrow();
  }, 30_000);
  it("a required second factor must be added before anything else works", async () => {
    const { server, ada, bob } = await twoPeople();
    await ada.confirmed("server.updateSettings", { requireSecondFactor: true });
    expect((await bob.call("server.info", {})).mustAddSecondFactor).toBe(true);
    await expect(bob.call("conversations.list", {})).rejects.toThrow(/second factor/);
    const { secret } = await bob.confirmed("account.startSecondFactor", {});
    const { totpCode } = await import("../../../packages/core/src/accounts/second-factor.ts");
    const step = Math.floor(Date.now() / 30_000);
    await bob.call("account.finishSecondFactor", { code: totpCode(secret, step) });
    expect(await bob.call("conversations.list", {})).toEqual([]);
    const next = new TestClient(server.port);
    expect(await next.signIn("signin", { username: "bob", password: next.password })).toMatchObject({ needsSecondFactor: true });
    expect((await next.signIn("signin", { username: "bob", password: next.password, secondFactor: totpCode(secret, step) } as never)).state).toBe("signed-in");
    await expect(bob.confirmed("account.removeSecondFactor", {})).rejects.toMatchObject({ code: "second-factor-required" });
  });
});
