import type { CommentTarget } from "@newharness/protocol";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { commentBox, comments, fitting, loadComments, openComment } from "./comments.ts";
import { openConversation, type OpenConversation } from "./open-conversation.ts";
import { client } from "./session.ts";
import { toasts } from "./toasts.ts";

const target = (quote: string, to: number): CommentTarget => ({ kind: "file", path: "a.ts", side: "new", from: 1, to, quote, hash: "" });
beforeEach(() => {
  toasts.set({ list: [] });
  commentBox.set(null);
  comments.set({ conversationId: null, list: [] });
  openConversation.set({ current: { id: "a", status: "ready" } as OpenConversation });
});
afterEach(() => { vi.restoreAllMocks(); });

it("quotes as many whole lines as fit, and never a part of one", () => {
  const line = "x".repeat(1500);
  expect(fitting(target(`${line}\n${line}`, 2))).toEqual(target(`${line}\n${line}`, 2));
  expect(fitting(target(`${line}\n${line}\n${line}`, 3))).toEqual(target(`${line}\n${line}`, 2));
  expect(fitting(target(`${"x".repeat(4000)}\n\n`, 3))).toEqual(target("x".repeat(4000), 1));
  expect(fitting(target("x".repeat(4001), 1))).toBeNull();
});

it("opens the box for the open conversation, and says when a line is too long", () => {
  openComment(target("x".repeat(4001), 1));
  expect(commentBox.get()).toBeNull();
  expect(toasts.get().list).toHaveLength(1);
  openComment(target(`${"x".repeat(4000)}\ny`, 2));
  expect(commentBox.get()).toMatchObject({ conversationId: "a", shortened: true, target: { to: 1 } });
});

it("shows the newest answer, also when an older one arrives after it", async () => {
  const answers: ((value: unknown) => void)[] = [];
  vi.spyOn(client, "request").mockImplementation((() => new Promise((resolve) => { answers.push(resolve); })) as never);
  const both = [loadComments("a"), loadComments("a")];
  answers[1]?.([{ id: "new" }]);
  answers[0]?.([{ id: "old" }]);
  await Promise.all(both);
  expect(comments.get().list).toEqual([{ id: "new" }]);
});
