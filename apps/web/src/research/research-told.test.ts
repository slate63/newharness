import { expect, it } from "vitest";
import { researchTold } from "./research-told.ts";

it("says in one line what the assistant was told of research", () => {
  expect(researchTold("research:k1", 'The user started research on the web. It runs in the background. Its question: "The research failed"')).toBe("You started research on the web");
  expect(researchTold("research:k1", "The research is finished. The user sees the report in the side panel.")).toBe("The research report is ready");
  expect(researchTold("research:k1", "The research failed. There is no report.")).toBe("The research ended without a report");
  expect(researchTold("research:k1", "The user cancelled the research. There is no report.")).toBe("You cancelled the research");
  expect(researchTold("mode", "The research failed.")).toBeUndefined();
});
