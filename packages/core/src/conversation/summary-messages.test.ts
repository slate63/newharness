import { expect, it } from "vitest";
import type { RenderedMessage } from "./render.ts";
import { summaryMessages } from "./summary-messages.ts";

it("the request for a summary joins the last message of the user, also when that one holds pictures", () => {
  const picture = { type: "picture", id: "a", name: "a.png", path: "/a", mediaType: "image/png", width: 28, height: 28 } as const;
  const before: RenderedMessage[] = [{ role: "system", content: "s" }, { role: "user", content: "look" }, { role: "assistant", content: "Yes." }];
  const asked = (last: RenderedMessage) => summaryMessages([...before, last], "Summarise.", [], "alpha", 8000).messages;
  const shown = { type: "text", text: "Pictures" } as const;
  expect(asked({ role: "user", content: [shown, picture] })).toEqual([...before, { role: "user", content: [shown, picture, { type: "text", text: "Summarise." }] }]);
  expect(asked({ role: "user", content: "more" })).toEqual([...before, { role: "user", content: "more\n\nSummarise." }]);
  expect(asked({ role: "assistant", content: "Done." }).at(-1)).toEqual({ role: "user", content: "Summarise." });
});
