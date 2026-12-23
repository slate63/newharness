import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PushedEvent } from "../../packages/protocol/src/index.ts";
import { FakeModel, type Script } from "./fake-model.ts";
import { Engine, type EngineHooks } from "../../packages/core/src/conversation/engine.ts";
import type { StoredConversation } from "../../packages/core/src/conversation/store.ts";
import type { Services } from "../../packages/core/src/server/services.ts";
import { Connections } from "../../packages/core/src/models/connections.ts";
import { Store } from "../../packages/core/src/storage/database.ts";
import { sha256 } from "../../packages/core/src/storage/ids.ts";
import { FileSecretStore } from "../../packages/core/src/storage/secrets.ts";
import { askUser } from "../../packages/core/src/tools/ask-user.ts";
import { Bus } from "../../packages/core/src/users/bus.ts";
import { type UserSpace, UserSpaces } from "../../packages/core/src/users/space.ts";
import type { Workspaces } from "../../packages/core/src/workspace/registry.ts";

/** A core without a server around it, on a scripted model. `second` is another program at `http://other:1`, on a connection of its own. */
export async function createHarness(script?: Script, hooks: Partial<EngineHooks> = {}, second?: FakeModel) {
  const dir = mkdtempSync(join(tmpdir(), "nh-core-"));
  const model = new FakeModel(script);
  const tables = new Store({ kind: "embedded", folder: null, prefix: `t${sha256(dir).slice(0, 12)}_` });
  const server = tables.server;
  const spaces = new UserSpaces(dir, tables);
  const connections = new Connections({
    server, userDb: (id) => spaces.get(id).db, secrets: new FileSecretStore(dir), networkFetch: () => (second ? (url, init) => (new URL(url).hostname === "other" ? second : model).fetch(url, init) : model.fetch),
  });
  const connection = connections.save("ada", "shared", { name: "Fake", kind: "llamacpp", address: "http://fake:1", enabled: true });
  await connections.refresh("ada", connection.id);
  const ref = { connectionId: connection.id, model: "fake-model" };
  connections.updateModel("ada", ref, { tools: true, reasoning: true });
  const connectSecond = async (to: FakeModel) => {
    const { id: connectionId } = connections.save("ada", "shared", { name: "Other", kind: "llamacpp", address: "http://other:1", enabled: true });
    const refreshed = await connections.refresh("ada", connectionId);
    const its = { connectionId, model: to.modelName };
    connections.updateModel("ada", its, { tools: true, reasoning: true });
    return { model: to, connection: refreshed, ref: its };
  };
  const other = second && (await connectSecond(second));
  const bus = new Bus();
  const pushed: PushedEvent[] = [];
  const log: string[] = [];
  const engine = new Engine({ bus, connections, log: (line) => log.push(line), hooks: { tools: () => [askUser], ...hooks } });
  const ada = spaces.get("ada");
  const open = new Set<string>();
  bus.add({ userId: "ada", sessionId: "s", open, send: (event) => pushed.push(event) });
  const create = (over: Partial<Omit<StoredConversation, "parentId">> = {}, space: UserSpace = ada) => {
    const conversation = space.createConversation({
      kind: "chat", pinned: false, incognito: false, workspaceId: null, projectId: null, model: ref, window: "chat", effort: "off", mode: "ask", instructions: "", ...over,
    });
    open.add(conversation.id);
    return conversation;
  };
  const say = async (id: string, text: string, space: UserSpace = ada) => { const sent = await engine.send(space, id, { text, attachments: [] }); await sent.finished; return sent.event; };
  const reply = (id: string, space: UserSpace = ada) => space.storeFor(id).path(id).findLast((event) => event.kind === "assistant");
  /** What the features for files and pictures do on a server: the store of made files finds the workspaces of agent work, and pages are told. The disk always has room. */
  const connectFiles = (workspaces: Workspaces) => {
    const services = { bus, workspaces, disk: { ensureRoom: async () => () => {} } } as unknown as Services;
    spaces.made.connect(services);
    spaces.pictures.connect(services);
  };
  return { dir, model, tables, server, spaces, connections, connection, ref, other, bus, pushed, engine, ada, create, say, reply, log, connectFiles };
}
