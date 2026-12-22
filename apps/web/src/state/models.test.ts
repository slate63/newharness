import { expect, it } from "vitest";
import { nameAmong } from "./models.ts";

it("shows the short name of a model, unless two would then look the same", () => {
  const list = ["google/gemma-4-12b", "gemma-4-12b", "zai-org/glm-4.7-flash", "/models/small.gguf"].map((id) => ({ id }));
  expect(list.map(({ id }) => nameAmong(id, list))).toEqual(["google/gemma-4-12b", "gemma-4-12b", "glm-4.7-flash", "small"]);
});
