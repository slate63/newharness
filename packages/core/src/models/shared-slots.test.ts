import type { ModelEndpoint } from "@newharness/runtime";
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
