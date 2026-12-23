import type { ModelRef } from "../../../packages/protocol/src/index.ts";
import { describe, expect, it } from "vitest";
import type { FakeRequest } from "../../fixtures/fake-model.ts";
import { Attachments } from "../../../packages/core/src/attachments/attachments.ts";
import { characters, tokensFor } from "../../../packages/core/src/conversation/tokens.ts";
import { Projects } from "../../../packages/core/src/projects/projects.ts";
import { createHarness } from "../../fixtures/harness.ts";

type Harness = Awaited<ReturnType<typeof createHarness>>;
const tokens = (request: FakeRequest) => tokensFor(characters(request.messages, request.tools), "not-learned");
const words = (count: number) => Buffer.from("word ".repeat(count));

/** A model with this window, which refuses what does not fit, with attachments and project files as on the server. */
async function make(size: number) {
  const sizes: Record<string, number> = { "fake-model": size };
  const projects = new Projects({ embed: async () => undefined, available: () => false } as never);
  let attachments: Attachments | undefined;
  const h: Harness = await createHarness((request) => {
    const most = sizes[request.model] as number;
    return tokens(request) > most ? { error: { status: 400, message: `request exceeds the available context size (${most} tokens)` } } : { text: "ok" };
  }, {
    userContent: (space, event, vision) => (attachments as Attachments).content(space, event, vision),
    background: async (space, { projectId }, _first, _compacting, window) => projects.background(space, projectId, window),
  });
  attachments = new Attachments(h.connections, {} as never, () => h.engine);
  h.model.contextSize = size;
  await h.connections.refresh("ada", h.connection.id);
  const add = (id: string, name: string, count: number) => (attachments as Attachments).add(h.ada, id, name, false, words(count));
  /** Another model, and a reply asked of it. */
  const moveTo = async (id: string, eventId: string, small: number) => {
    sizes.small = small;
    const { id: connectionId } = h.connections.save("ada", "shared", { name: "Small", kind: "llamacpp", address: "http://small:1", enabled: true, custom: { apiPath: "", modelNames: ["small"], contextSize: small, extraBody: {} } });
    await h.connections.refresh("ada", connectionId);
    const ref: ModelRef = { connectionId, model: "small" };
    await h.engine.regenerate(h.ada, id, eventId, ref);
    await expect.poll(() => h.engine.isRunning(id)).toBe(false);
  };
  return { h, projects, add, moveTo };
}

describe("files in a large window", () => {
  it("are sent in full only while all files of a message leave room for the rest", async () => {
    const { h, add } = await make(131_072);
    const { id } = h.create();
    // Together, as a page uploads them.
    const files = await Promise.all(Array.from({ length: 12 }, (_, index) => add(id, `file-${index}.txt`, 8900)));
    const whole = files.filter((file) => file.delivery === "text").length;
    expect(whole).toBeGreaterThan(1);
    expect(files.filter((file) => file.delivery === "stored")).toHaveLength(12 - whole);
    await (await h.engine.send(h.ada, id, { text: "compare", attachments: files })).finished;
    expect(h.reply(id)?.body).toMatchObject({ text: "ok", finish: "stop" });
    // Those are sent, so the next message has room of its own.
    expect((await add(id, "next.txt", 8900)).delivery).toBe("text");
  });
  it("are measured against the model that answers now", async () => {
    const { h, add, moveTo } = await make(1_000_000);
    const { id } = h.create();
    const first = await h.say(id, "hi");
    expect((await add(id, "before.txt", 50_000)).delivery).toBe("text");
    await moveTo(id, first.id, 32_768);
    const file = await add(id, "after.txt", 50_000);
    expect(file.delivery).toBe("stored");
    await (await h.engine.send(h.ada, id, { text: "read", attachments: [file] })).finished;
    expect(h.reply(id)?.body).toMatchObject({ text: "ok", finish: "stop" });
  });
  it("of a project are listed by name after a move to a model they would fill", async () => {
    const { h, projects, moveTo } = await make(200_000);
    const project = projects.create(h.ada, "p", "");
    await projects.addFile(h.ada, project.id, "ref.txt", words(28_000));
    const { id } = h.create({ projectId: project.id });
    const first = await h.say(id, "hi");
    expect(tokens(h.model.requests.at(-1) as FakeRequest)).toBeGreaterThan(30_000);
    const before = h.model.requests.length;
    await moveTo(id, first.id, 32_768);
    const sent = h.model.requests.slice(before);
    expect(sent).toHaveLength(1);
    expect(tokens(sent[0] as FakeRequest)).toBeLessThan(8000);
  });
});

it("tells the page once a length is known, also when it is the one that was assumed", async () => {
  const { h } = await make(32_768);
  const own = h.model.fetch;
  let loaded = false;
  Object.assign(h.model, { fetch: (async (url, init) => {
    const { pathname } = new URL(url);
    if (pathname === "/v1/chat/completions") loaded = true;
    return pathname === "/api/v1/models" ? Response.json({ models: [{ key: "fake-model", max_context_length: 131_072, loaded_instances: loaded ? [{ id: "fake-model", config: { context_length: 32_768 } }] : [] }] }) : own(url, init);
  }) satisfies typeof own });
  const { id: connectionId } = h.connections.save("ada", "shared", { name: "LM", kind: "lmstudio", address: "http://lm:1", enabled: true });
  await h.connections.refresh("ada", connectionId);
  const { id } = h.create({ model: { connectionId, model: "fake-model" } });
  expect(h.engine.contextUse(h.ada, id).assumed).toBe(true);
  await h.say(id, "hi");
  await expect.poll(() => h.pushed.findLast((event) => event.type === "conversation.context")).toMatchObject({ context: { assumed: false, window: 32_768 } });
});
