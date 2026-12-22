import type { Connection, ConnectionModel } from "@newharness/protocol";
import { expect, it } from "vitest";
import { contextFacts, mayEnterLength } from "./context-length.ts";

it.each<[string, number | null, number | null, boolean, string[]]>([
  ["reported", 16_384, null, false, ["Context length 16k, reported by the program"]],
  ["less than the model could do", 16_384, 131_072, false, ["Context length 16k, reported by the program", "Model maximum 128k"]],
  ["all the model can do", 131_072, 131_072, false, ["Context length 128k, reported by the program"]],
  ["a round number of thousands", 128_000, 256_000, false, ["Context length 128k, reported by the program", "Model maximum 256k"]],
  ["set by hand", 24_576, null, true, ["Context length 24k, set by hand"]],
  ["not stated", null, null, false, ["The program has given no context length, so chats assume 32k and agent work 64k"]],
  ["not loaded", null, 131_072, false, ["Only the maximum is known, usually because the model is not loaded, so chats assume 32k and agent work 64k", "Model maximum 128k"]],
  ["not loaded and small", null, 8192, false, ["Only the maximum is known, usually because the model is not loaded, so 8k is assumed"]],
])("says it when it is %s", (_name, contextSize, contextMaximum, byHand, facts) => {
  expect(contextFacts({ contextSize, contextMaximum }, byHand)).toEqual(facts);
});

const model = (contextSize: number | null, contextMaximum: number | null = null, purpose: ConnectionModel["purpose"] = "chat") => ({ contextSize, contextMaximum, purpose }) as ConnectionModel;
it.each<[string, Connection["kind"], ConnectionModel[], boolean]>([
  ["no model has one", "openai", [model(null), model(null)], true],
  ["there is only a maximum, and no program that would tell once it is loaded", "openai", [model(null, 131_072)], true],
  ["it comes once a model is loaded", "lmstudio", [model(null, 131_072), model(null, 8192)], false],
  ["LM Studio does not know one of them", "lmstudio", [model(null, 131_072), model(null)], true],
  ["another model has one, which would be replaced", "lmstudio", [model(8192), model(null)], false],
  ["there are no chat models", "openai", [model(null, null, "embedding")], false],
])("offers to enter one length for the connection only where that helps: %s", (_name, kind, models, offered) => {
  const custom = { apiPath: "", modelNames: [], contextSize: null, extraBody: {} };
  expect(mayEnterLength({ kind, models, custom })).toBe(offered);
  expect(mayEnterLength({ kind, models, custom: { ...custom, contextSize: 8192 } })).toBe(false);
});
