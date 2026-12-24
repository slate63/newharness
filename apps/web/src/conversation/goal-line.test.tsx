import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { call } from "../state/calls.ts";
import type { Store } from "../state/store.ts";
import { GoalLine } from "./goal-line.tsx";

vi.mock("../state/calls.ts", () => ({ call: vi.fn(() => Promise.resolve({})), attempt: (action: () => Promise<unknown>) => action() }));
// Without a browser there is nothing to follow a store with, so it is read once.
vi.mock("../state/store.ts", async (original) => ({ ...(await original<object>()), useStore: <T,>(store: Store<T>, select: (value: T) => unknown = (value) => value) => select(store.get()) }));

afterEach(() => vi.unstubAllGlobals());

describe("the line with the goal", () => {
  it("is not there without a goal", () => {
    expect(renderToStaticMarkup(<GoalLine id="c" goal={null} />)).toBe("");
  });
  it("shows the goal as text, and Clear takes it away and moves the focus to the message box", async () => {
    const markup = renderToStaticMarkup(<GoalLine id="c" goal="<b>all tests</b> pass" />);
    expect(markup).toContain("Goal: &lt;b&gt;all tests&lt;/b&gt; pass");
    expect(markup).toContain(">Clear</button>");
    expect(markup).toContain('aria-label="Clear the goal"');
    const focus = vi.fn();
    const querySelector = vi.fn(() => ({ focus }));
    vi.stubGlobal("document", { querySelector });
    const line = GoalLine({ id: "c", goal: "all tests pass" }) as ReactElement<{ children: [ReactElement, ReactElement<{ action: () => Promise<unknown> }>] }>;
    await line.props.children[1].props.action();
    expect(call).toHaveBeenCalledWith("conversations.setGoal", { id: "c", goal: null });
    expect(querySelector).toHaveBeenCalledWith(".composer textarea");
    expect(focus).toHaveBeenCalledOnce();
  });
  it("keeps a long goal to one line, with all of it in the title", () => {
    const goal = "a".repeat(2000);
    const markup = renderToStaticMarkup(<GoalLine id="c" goal={goal} />);
    expect(markup).toContain(`<span class="goal-text" title="${goal}">Goal: ${goal}</span>`);
  });
});
