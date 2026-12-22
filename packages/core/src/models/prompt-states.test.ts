import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModelEndpoint } from "@newharness/runtime";
import { expect, it } from "vitest";
import { PromptStates } from "./prompt-states.ts";

function world(mostBytes?: number) {
  const usersDir = mkdtempSync(join(tmpdir(), "nh-states-"));
  const exchange = join(usersDir, ".exchange");
  mkdirSync(exchange);
  const calls: string[] = [];
  let slot = "";
  const { readFileSync } = process.getBuiltinModule("node:fs");
  const fetch = (async (url: string, init: { body: string }) => {
    const action = new URL(url).searchParams.get("action");
    const { filename } = JSON.parse(init.body) as { filename?: string };
    if (action === "save") writeFileSync(join(exchange, filename as string), slot);
    if (action === "restore") slot = readFileSync(join(exchange, filename as string), "utf8");
    if (action === "erase") slot = "";
    calls.push(`${action}${action === "erase" ? "" : `:${slot}`}`);
    return new Response("{}");
  }) as unknown as ModelEndpoint["fetch"];
  const endpoint = { kind: "bundled", baseUrl: "http://model", model: "m.gguf", fetch } as ModelEndpoint;
  const states = new PromptStates({ exchange, usersDir, ...(mostBytes ? { mostBytes } : {}) });
  const folder = (user: string, conversation: string) => join(usersDir, user, "conversations", conversation);
  const talk = async (user: string, conversation: string | null, options: { keep?: boolean } = {}) => {
    await states.enter("main", endpoint, { user, conversation, ...(conversation && options.keep !== false ? { folder: () => folder(user, conversation) } : {}) }, false);
    const before = slot;
    slot ||= `${user}/${conversation}`;
    return before;
  };
  return { states, calls, talk, folder, usersDir, exchange };
}

it("puts a conversation's own state back when it returns, and nobody else's", async () => {
  const { talk, calls } = world();
  expect(await talk("ada", "one")).toBe("");
  expect(await talk("bob", "two")).toBe("");
  expect(await talk("ada", "one")).toBe("ada/one");
  expect(await talk("ada", "one")).toBe("ada/one");
  expect(await talk("bob", "two")).toBe("bob/two");
  // Every change of hands empties the slot first.
  expect(calls).toEqual(["save:ada/one", "erase", "save:bob/two", "erase", "restore:ada/one", "save:ada/one", "erase", "restore:bob/two"]);
});
it("never keeps an incognito conversation or a utility request", async () => {
  const { talk, states } = world();
  await talk("ada", "secret", { keep: false });
  await talk("ada", null);
  expect(await talk("ada", null)).toBe("");
  expect(await talk("ada", "secret", { keep: false })).toBe("");
  expect(states.bytes("ada")).toBe(0);
});
it("clears one person's states and leaves the other's", async () => {
  const { talk, states } = world();
  await talk("ada", "one"); await talk("bob", "two"); await talk("ada", "three");
  states.clear("ada");
  expect([states.bytes("ada"), states.bytes("bob")]).toEqual([0, 7]);
  // Not even what the slot still held.
  await talk("bob", "two");
  expect(states.bytes("ada")).toBe(0);
});
it("drops the least recently used beyond the limit", async () => {
  const { talk, folder } = world(16);
  for (const name of ["one", "two", "six", "ten"]) { await talk("ada", name); await new Promise((r) => setTimeout(r, 15)); }
  await talk("ada", "end");
  const kept = ["one", "two", "six", "ten"].filter((name) => existsSync(folder("ada", name)) && process.getBuiltinModule("node:fs").readdirSync(folder("ada", name)).length);
  expect(kept).toEqual(["six", "ten"]);
});
it("goes on when the person who held the slot is gone", async () => {
  const { states, usersDir, calls } = world();
  let deleted = false;
  const endpoint = { kind: "bundled", baseUrl: "http://model", model: "m.gguf", fetch: async (url: string) => { calls.push(String(new URL(url).searchParams.get("action"))); return new Response("{}"); } } as unknown as ModelEndpoint;
  await states.enter("other", endpoint, { user: "bob", conversation: "two", folder: () => { if (deleted) throw new Error("database is not open"); return join(usersDir, "bob"); } }, false);
  deleted = true;
  calls.length = 0;
  await states.enter("other", endpoint, { user: "ada", conversation: "one" }, true);
  // Nothing is saved for them, and the slot is emptied before anyone else has it.
  expect(calls).toEqual(["erase"]);
  await states.enter("other", endpoint, { user: "bob", conversation: "two", folder: () => { throw new Error("gone"); } }, true);
  await expect(states.close(() => endpoint)).resolves.toBeUndefined();
});
it("drops a state that was being saved while its owner cleared their caches", async () => {
  const { states, usersDir, exchange } = world();
  const endpoint = { kind: "bundled", baseUrl: "http://model", model: "m.gguf", fetch: async (url: string, init: { body: string }) => {
    if (url.includes("save")) { writeFileSync(join(exchange, (JSON.parse(init.body) as { filename: string }).filename), "text"); states.clear("ada"); }
    return new Response("{}");
  } } as unknown as ModelEndpoint;
  const folder = join(usersDir, "ada", "conversations", "one");
  await states.enter("s", endpoint, { user: "ada", conversation: "one", folder: () => folder }, false);
  await states.enter("s", endpoint, { user: "bob", conversation: "two" }, true);
  expect(states.bytes("ada")).toBe(0);
});
it("empties a shared llama.cpp server whatever kind it was saved as, and then stops showing cached counts", async () => {
  const { states } = world();
  const asked: string[] = [];
  const endpoint = (kind: string, status = 200) => ({ kind, connection: `${kind}-connection`, baseUrl: `http://${kind}${status}`, model: "m", fetch: async (url: string) => { asked.push(url); return new Response("{}", { status }); } }) as unknown as ModelEndpoint;
  const enter = (kind: string, status: number, changed: boolean) => states.enter(`${kind}${status}`, endpoint(kind, status), { user: "x", conversation: null }, changed);
  await enter("openai", 200, false);
  expect([asked.length, states.showsCache("openai200")]).toEqual([0, true]);
  await enter("openai", 200, true); await enter("anthropic", 200, true); await enter("openai", 200, true);
  expect(asked).toEqual(["http://openai200/slots/0?action=erase", "http://anthropic200/slots/0?action=erase", "http://openai200/slots/0?action=erase"]);
  expect(states.showsCache("openai200")).toBe(false);
  // One that has no such request is asked once.
  asked.length = 0;
  await enter("openai", 404, true); await enter("openai", 404, true);
  expect(asked).toHaveLength(1);
  // A refusal for another reason, such as a wrong key, settles nothing.
  asked.length = 0;
  await enter("openai", 401, true); await enter("openai", 401, true);
  expect(asked).toHaveLength(2);
  // What one person's connection answered does not hold for another connection to the same address.
  asked.length = 0;
  const same = (kind: string, connection: string, status: number) => states.enter("same", { ...endpoint(kind, status), baseUrl: "http://same", connection } as ModelEndpoint, { user: "x", conversation: null }, true);
  await same("vllm", "bobs", 404); await same("openai", "shared", 200); await same("llamacpp", "other", 501); await same("llamacpp", "other", 200);
  expect(asked).toHaveLength(4);
});
