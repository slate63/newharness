import { afterEach, describe, expect, it, vi } from "vitest";
import { createHarness } from "../../fixtures/harness.ts";
import type { ConnectionKind, ConnectionModel } from "../../../packages/protocol/src/index.ts";
import type { Fetch } from "../../../packages/runtime/src/index.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

const running: TestServer[] = [];
afterEach(async () => { vi.useRealTimers(); await Promise.all(running.splice(0).map((server) => server.stop())); });

type Harness = Awaited<ReturnType<typeof createHarness>>;
const usual = { apiPath: "", modelNames: [] as string[], contextSize: null as number | null, extraBody: {} };
const model = (h: Harness, id = "fake-model") => h.connections.get("ada", h.connection.id).models.find((each) => each.id === id);
const refresh = (h: Harness) => h.connections.refresh("ada", h.connection.id);
const save = (h: Harness, kind: ConnectionKind, custom: Partial<typeof usual> = {}) => { h.connections.save("ada", "shared", { id: h.connection.id, name: "Fake", kind, address: "http://fake:1", enabled: true, custom: { ...usual, ...custom } }); return refresh(h); };
/** Answers some addresses in place of the fake model's own, and notes what is asked. */
function answers(h: Harness, replace: (path: string, body: string) => unknown = () => undefined) {
  const own = h.model.fetch;
  const asked: string[] = [];
  const fetch: Fetch = async (url, init) => {
    const { pathname } = new URL(url);
    asked.push(pathname);
    const answer = replace(pathname, String(init?.body ?? ""));
    return answer === undefined ? own(url, init) : answer instanceof Response ? answer : Response.json(answer);
  };
  Object.assign(h.model, { fetch });
  return asked;
}
/** As a version of the server stored it that did not note who set it. */
function storedBefore(h: Harness, vision: boolean) {
  const [row] = h.server.all("SELECT id, body FROM connections");
  const body = JSON.parse(String(row?.body)) as { models: Partial<ConnectionModel>[] };
  for (const each of body.models) { delete each.visionSet; each.vision = vision; }
  h.server.run("UPDATE connections SET body = ? WHERE id = ?", JSON.stringify(body), String(row?.id));
}
const studio = (sees: Record<string, boolean | undefined>) => (path: string) => (path === "/v1/models" ? { data: Object.keys(sees).map((id) => ({ id })) }
  : path === "/api/v1/models" ? { models: Object.entries(sees).map(([key, vision]) => ({ type: "llm", key, loaded_instances: [], max_context_length: 262_144, ...(vision === undefined ? {} : { capabilities: { vision } }) })) }
    : path === "/props" ? { error: "Unexpected endpoint or method." } : undefined);

describe("whether a model sees", () => {
  it("is learned from its program, for a model nobody ticked", async () => {
    const h = await createHarness();
    expect(model(h)).toMatchObject({ vision: false, visionSet: false });
    h.model.vision = true;
    await refresh(h);
    expect(model(h)).toMatchObject({ vision: true, visionSet: false });
    h.model.vision = false;
    await refresh(h);
    expect(model(h)).toMatchObject({ vision: false, visionSet: false });
  });
  it("is learned for each model of LM Studio, although none is loaded", async () => {
    const h = await createHarness();
    answers(h, studio({ "google/gemma-4-12b": true, "org/blind": false, "org/silent": undefined }));
    for (const kind of ["lmstudio", "openai"] as const) {
      await save(h, kind);
      expect(["google/gemma-4-12b", "org/blind", "org/silent"].map((id) => model(h, id)?.vision), kind).toEqual([true, false, false]);
    }
  });
  it("stays as it was when the program says nothing about it, or does not answer", async () => {
    const h = await createHarness();
    h.model.vision = true;
    await refresh(h);
    h.model.vision = undefined;
    await refresh(h);
    expect(model(h)?.vision).toBe(true);
    answers(h, (path) => (path === "/props" ? new Response("busy", { status: 503 }) : undefined));
    await refresh(h);
    expect(model(h)?.vision).toBe(true);
  });
  it("is noticed before a message too, when the program was started anew", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const h = await createHarness();
    h.model.vision = true;
    vi.setSystemTime(Date.now() + 240_000);
    await h.say(h.create().id, "one");
    expect(model(h)).toMatchObject({ vision: true, visionSet: false, contextSize: 32_768 });
  });
  it("is what the person stored with an earlier version, if that was yes", async () => {
    const h = await createHarness();
    storedBefore(h, true);
    h.model.vision = false;
    await refresh(h);
    expect(model(h)).toMatchObject({ vision: true, visionSet: true });
    storedBefore(h, false);
    h.model.vision = true;
    await refresh(h);
    expect(model(h)).toMatchObject({ vision: true, visionSet: false });
  });
  it("is not taken from llama.cpp when the connection has several models to chat with", async () => {
    const h = await createHarness();
    h.model.vision = true;
    const asked = answers(h, (path) => (path === "/v1/models" ? { data: [{ id: "fake-model" }, { id: "other" }] } : undefined));
    await refresh(h);
    await h.connections.checkLengths("ada", h.connection.id, "fake-model", true);
    await h.connections.checkLengths("ada", h.connection.id, undefined, true);
    expect(asked).toContain("/props");
    expect([model(h)?.vision, model(h, "other")?.vision]).toEqual([false, false]);
    // One that was entered by hand is one of them.
    const named = await createHarness();
    named.model.vision = true;
    await save(named, "llamacpp", { modelNames: ["house-model"] });
    await named.connections.checkLengths("ada", named.connection.id, "house-model", true);
    expect([model(named)?.vision, model(named, "house-model")?.vision]).toEqual([false, false]);
  });
  it("is learned with one question when the list already states the length", async () => {
    const h = await createHarness();
    Object.assign(h.model, { vision: true, listsLength: true, contextSize: 16_384 });
    const asked = answers(h);
    await refresh(h);
    expect(model(h)).toMatchObject({ vision: true, contextSize: 16_384 });
    expect(asked.filter((path) => path === "/props")).toHaveLength(1);
  });
});

describe("a length set by hand for the connection", () => {
  it("stays, and the rest is learned all the same", async () => {
    const h = await createHarness();
    h.model.vision = true;
    await save(h, "llamacpp", { contextSize: 8192 });
    expect(model(h)).toMatchObject({ vision: true, contextSize: 8192 });
    const other = await createHarness();
    answers(other, studio({ "google/gemma-4-12b": true }));
    await save(other, "lmstudio", { contextSize: 8192, modelNames: ["gemma-4-12b"] });
    expect(model(other, "google/gemma-4-12b")).toMatchObject({ vision: true, contextSize: 8192, listedAs: null });
    expect(model(other, "gemma-4-12b")).toMatchObject({ vision: true, contextSize: 8192, listedAs: "google/gemma-4-12b" });
  });
  it("stays for one model alone as well", async () => {
    const h = await createHarness();
    h.connections.setLength("ada", h.ref, 8192);
    h.model.vision = true;
    await refresh(h);
    expect(model(h)).toMatchObject({ vision: true, contextSize: 8192, contextByHand: 8192 });
  });
});

describe("on the whole server", () => {
  it("shows what the program says until a person says otherwise, and keeps to the person then", async () => {
    const server = await startTestServer();
    running.push(server);
    const ada = await server.administrator();
    const [connection] = await ada.call("models.connections", {});
    const id = connection?.id as string;
    const ref = { connectionId: id, model: "fake-model" };
    const sees = async () => (await ada.call("models.connections", {}))[0]?.models.find((each) => each.id === ref.model);
    expect(await sees()).toMatchObject({ vision: false, visionSet: false });
    server.model.vision = true;
    await ada.call("models.refresh", { id });
    expect(await sees()).toMatchObject({ vision: true, visionSet: false });
    // Other settings of the model say nothing about it.
    await ada.call("models.updateModel", { ref, sampling: { temperature: 0.5 }, hidden: false });
    expect(await sees()).toMatchObject({ vision: true, visionSet: false });
    expect(await ada.call("models.updateModel", { ref, vision: false })).toMatchObject({ vision: false, visionSet: true });
    await ada.call("models.refresh", { id });
    expect(await sees()).toMatchObject({ vision: false, visionSet: true });
    await ada.call("models.updateModel", { ref, vision: true });
    server.model.vision = false;
    await ada.call("models.refresh", { id });
    expect(await sees()).toMatchObject({ vision: true, visionSet: true });
  });
});
