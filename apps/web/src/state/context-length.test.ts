import { expect, it } from "vitest";
import { contextFacts } from "./context-length.ts";

it.each<[string, number | null, number | null, boolean, string[]]>([
  ["reported", 16_384, null, false, ["Context length 16k, reported by the program"]],
  ["less than the model could do", 16_384, 131_072, false, ["Context length 16k, reported by the program", "Model maximum 128k"]],
  ["all the model can do", 131_072, 131_072, false, ["Context length 128k, reported by the program"]],
  ["a round number of thousands", 128_000, 256_000, false, ["Context length 128k, reported by the program", "Model maximum 256k"]],
  ["set by hand", 24_576, null, true, ["Context length 24k, set by hand"]],
  ["not stated", null, null, false, ["The program has given no context length, so chats assume 32k and agent work 64k"]],
  ["not loaded", null, 131_072, false, ["Context length not known until the model is loaded, so chats assume 32k and agent work 64k", "Model maximum 128k"]],
  ["not loaded and small", null, 8192, false, ["Context length not known until the model is loaded, so 8k is assumed"]],
])("says it when it is %s", (_name, contextSize, contextMaximum, byHand, facts) => {
  expect(contextFacts({ contextSize, contextMaximum }, byHand)).toEqual(facts);
});
