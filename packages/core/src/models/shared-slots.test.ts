import { clearSlots, type ModelEndpoint } from "@newharness/runtime";
import { expect, it } from "vitest";
import { SharedSlots } from "./shared-slots.ts";

it("empties a shared llama.cpp server whatever kind it was saved as, and then stops showing cached counts", async () => {
  const slots = new SharedSlots();
  const asked: string[] = [];
  const endpoint = (kind: string, status = 200) => ({ kind, connection: `${kind}-connection`, baseUrl: `http://${kind}${status}`, model: "m", fetch: async (url: string) => { asked.push(url); return new Response("{}", { status }); } }) as unknown as ModelEndpoint;
  const enter = (kind: string, status: number, changed: boolean) => slots.enter(`${kind}${status}`, endpoint(kind, status), changed);
  await enter("openai", 200, false);
  expect([asked.length, slots.showsCache("openai200")]).toEqual([0, true]);
  await enter("openai", 200, true); await enter("anthropic", 200, true); await enter("openai", 200, true);
  expect(asked).toEqual(["http://openai200/slots/0?action=erase", "http://anthropic200/slots/0?action=erase", "http://openai200/slots/0?action=erase"]);
  expect(slots.showsCache("openai200")).toBe(false);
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
  const same = (kind: string, connection: string, status: number) => slots.enter("same", { ...endpoint(kind, status), baseUrl: "http://same", connection } as ModelEndpoint, true);
  await same("vllm", "bobs", 404); await same("openai", "shared", 200); await same("llamacpp", "other", 501); await same("llamacpp", "other", 200);
  expect(asked).toHaveLength(4);
});

/** A llama.cpp server with this many slots, each with somebody's text. */
function program(slots: number, answer: (slot: number) => number | "silent" = () => 200) {
  const full = new Set(Array.from({ length: slots }, (_, slot) => slot));
  const asked: number[] = [];
  const fetch = async (url: string) => {
    const slot = Number(/slots\/(\d+)\?action=erase$/.exec(url)?.[1]);
    asked.push(slot);
    const status = answer(slot);
    if (status === "silent") throw new Error("no answer");
    if (status !== 200) return new Response("{}", { status });
    if (slot >= slots) return Response.json({ error: { message: "Invalid slot ID" } }, { status: 400 });
    full.delete(slot);
    return Response.json({ id_slot: slot, n_erased: 12 });
  };
  return { full, asked, endpoint: { kind: "llamacpp", connection: "c", baseUrl: "http://many", model: "m", fetch } as unknown as ModelEndpoint };
}
it.each([1, 2, 4, 16])("empties all %i slots of a llama.cpp server, however many are used now", async (count) => {
  const { full, asked, endpoint } = program(count);
  await new SharedSlots().enter("many", endpoint, true);
  expect([...full]).toEqual([]);
  // One more is asked for, to learn that there is none.
  expect(asked).toHaveLength(count + 1);
});
it("goes on past a slot that could not be emptied, and stops when the program is gone", async () => {
  const one = program(4, (slot) => (slot === 1 ? 500 : 200));
  expect(await clearSlots(one.endpoint)).toBe("failed");
  expect([...one.full]).toEqual([1]);
  const dead = program(8, (slot) => (slot > 1 ? "silent" : 200));
  expect(await clearSlots(dead.endpoint)).toBe("failed");
  expect(dead.asked.length).toBeLessThan(6);
});
it("does not ask for ever where every number is answered", async () => {
  const { asked, endpoint } = program(5000);
  await clearSlots(endpoint);
  expect(asked.length).toBeLessThanOrEqual(256);
});
