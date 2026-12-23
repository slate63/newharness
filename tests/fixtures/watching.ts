import { expect, vi } from "vitest";
import { startsOf } from "../../packages/core/src/starts/starts.ts";
import { watcherOf } from "../../packages/core/src/starts/watcher.ts";
import type { StartDraft } from "../../packages/protocol/src/index.ts";
import { start as startServer } from "./assistant.ts";
import type { TestClient } from "./client.ts";
import type { FakeWeb } from "./fake-web.ts";

export const minute = 60_000;

export const draft = (when: StartDraft["when"], change: Partial<StartDraft> = {}): StartDraft => ({
  name: "News", enabled: true, when, does: { kind: "chat", projectId: null, web: false }, prompt: "What is new?", model: null,
  ifStillGoing: "after", withLast: false, tellMe: "always", whenAsked: "refuse", tools: [], ...change,
});

/** A whole server whose clock only the test moves. Whoever uses it gives the real clock back with `vi.useRealTimers`. */
export async function setUp(options: { web?: FakeWeb; env?: Record<string, string> } = {}) {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-12-22T10:00:30Z") });
  const all = await startServer({ script: () => ({ text: "Rain." }), ...options });
  const { services } = all.server.core;
  const starts = startsOf(services), watcher = watcherOf(services);
  const spaceOf = async (client: TestClient) => services.spaces.get((await client.call("server.info", {})).user.id);
  const space = await spaceOf(all.ada);
  const told: string[] = [];
  const tell = services.engine.notices.tell.bind(services.engine.notices);
  services.engine.notices.tell = (to, notice) => { told.push(notice.state); tell(to, notice); };
  const nextLook = (id: string, of = space) => Number(of.db.get("SELECT next_at FROM start_state WHERE start_id = ?", id)?.next_at ?? 0);
  /** In minutes. While a test waits for something, its clock moves on a little. */
  const waits = (id: string) => Math.round((nextLook(id) - Date.now()) / minute);
  /** Lets the clock of the server look, and waits until everything that was due has been looked at. */
  const look = async (id: string, of = space) => {
    services.jobs.tick();
    await expect.poll(() => !starts.get(of, id).enabled || nextLook(id, of) > Date.now(), { timeout: 15_000 }).toBe(true);
  };
  return {
    ...all, services, starts, watcher, space, spaceOf, told, nextLook, waits, look,
    runs: (id: string, of = space) => starts.history(of, id),
    save: async (start: StartDraft, client = all.ada) => (await client.call("starts.save", { start })).id,
    later: async (id: string, ms: number) => { vi.setSystemTime(Date.now() + ms); await look(id); },
  };
}
