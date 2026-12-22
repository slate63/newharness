import { describe, expect, it } from "vitest";
import { chatCommand } from "./chat-command.ts";
import { warning } from "./context-warning.ts";

const use = { window: 1000, used: 0, trimAt: 600, compactAt: 800, parts: [], automatic: true, compacting: false, due: false, assumed: false };

describe("the warning about the window", () => {
  it("comes shortly before compacting, and not while it is made", () => {
    expect(warning({ ...use, used: 690 })).toBeNull();
    expect(warning({ ...use, used: 750 })).toMatch(/^5% of the window left before/);
    expect(warning({ ...use, used: 900, due: true })).toMatch(/next message compacts/);
    expect(warning({ ...use, used: 900 })).toBeNull();
    expect(warning({ ...use, used: 900, due: true, compacting: true })).toBeNull();
    expect(warning({ ...use, window: 0 })).toBeNull();
  });
  it("comes earlier when nothing is compacted by itself", () => {
    expect(warning({ ...use, automatic: false, used: 690 })).toBeNull();
    expect(warning({ ...use, automatic: false, used: 800 })).toMatch(/^20% .*off/);
    expect(warning({ ...use, automatic: false, used: 1200 })).toMatch(/^0%/);
  });
});

describe("commands about the conversation", () => {
  it("are told from messages", () => {
    expect(chatCommand("/compact", [])).toEqual({ name: "compact", rest: "" });
    expect(chatCommand("/compact the API names\nand dates ", [])).toEqual({ name: "compact", rest: "the API names\nand dates" });
    expect(chatCommand("/context", [])).toEqual({ name: "context", rest: "" });
    for (const text of ["/compactor", "please /compact", "compact", "/other"]) expect(chatCommand(text, []), text).toBeNull();
  });
  it("give way to a skill of the same name", () => { expect(chatCommand("/compact", ["compact"])).toBeNull(); });
});
