import type { Job, JobState } from "@newharness/protocol";
import { describe, expect, it } from "vitest";
import { groupJobs, jobActions } from "./states.ts";

const job = (id: string, state: JobState, change: Partial<Job> = {}): Job => ({
  id, conversationId: id, title: id, prompt: "", workspaceId: "w", state, mode: "ask", limits: { turns: 1, minutes: 1 }, scheduleId: null, position: null, createdAt: "2026-12-01", startedAt: null, endedAt: null, summary: "", problem: "", ...change,
});

describe("the list of jobs", () => {
  it("puts what waits for a person first and keeps the queue in order", () => {
    const groups = groupJobs([job("old", "finished", { endedAt: "2026-12-02" }), job("q2", "queued", { position: 2 }), job("ask", "waiting_answer"), job("q1", "queued", { position: 1 }), job("new", "failed", { endedAt: "2026-12-03" })]);
    expect(groups.map((group) => [group.key, group.list.map((each) => each.id)])).toEqual([["waiting", ["ask"]], ["queued", ["q1", "q2"]], ["ended", ["new", "old"]]]);
  });
  it("offers only what the server allows", () => {
    expect([jobActions("queued"), jobActions("failed"), jobActions("finished")]).toEqual([["pause", "cancel"], ["resume", "delete"], ["delete"]]);
  });
});
