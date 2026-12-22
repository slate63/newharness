import type { Connection } from "@newharness/protocol";
import { expect, it } from "vitest";
import { answeredLabel, modelLabel, models, nameAmong } from "./models.ts";

it("shows the short name of a model, unless two would then look the same", () => {
  const list = ["google/gemma-4-12b", "gemma-4-12b", "zai-org/glm-4.7-flash", "/models/small.gguf"].map((id) => ({ id }));
  expect(list.map(({ id }) => nameAmong(id, list))).toEqual(["google/gemma-4-12b", "gemma-4-12b", "glm-4.7-flash", "small"]);
});

it("calls a model the same wherever it is named", () => {
  const connections = [{ id: "studio", models: ["google/gemma-4-12b", "gemma-4-12b", "zai-org/glm-4.7-flash"].map((id) => ({ id })) }] as unknown as Connection[];
  models.set({ connections, roles: null });
  for (const [model, name] of [["google/gemma-4-12b", "google/gemma-4-12b"], ["gemma-4-12b", "gemma-4-12b"], ["zai-org/glm-4.7-flash", "glm-4.7-flash"]] as const) {
    expect(modelLabel({ connectionId: "studio", model })).toBe(name);
    expect(answeredLabel(model)).toBe(name);
  }
  // Its connection is gone, or not loaded yet.
  expect(modelLabel({ connectionId: "other", model: "google/gemma-4-12b" })).toBe("gemma-4-12b");
  expect(answeredLabel("somebody/else")).toBe("else");
  expect(answeredLabel("")).toBe("");
});
