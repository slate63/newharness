import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { FakeReply, FakeRequest } from "../fixtures/fake-model.ts";
import { isHelper, startLeaving, stepsOf } from "../fixtures/leaving.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0)) await stop(); });

describe("work whose hosts are closed", () => {
  it("reaches no host that its workspace allows, by none of its commands nor a helper's, and no card offers one", async () => {
    const asked: string[] = [];
    const target = createServer((request, response) => { asked.push(request.url ?? ""); response.end("reached"); });
    await new Promise<void>((resolve) => { target.listen(0, "127.0.0.1", resolve); });
    cleanup.push(() => { target.closeAllConnections(); target.close(); });
    const host = `127.0.0.1:${(target.address() as AddressInfo).port}`;

    const h = await startLeaving(cleanup);
    await h.ada.confirmed("server.updateSettings", { hostList: [host, "two.example"], allowedPrivate: [...(await h.ada.call("server.settings", {})).allowedPrivate, host] });
    const { id: workspaceId } = await h.ada.call("workspaces.create", { name: "Garden", kind: "scratch" });
    await h.ada.confirmed("workspaces.update", { id: workspaceId, hosts: [host] });

    const said: string[] = [];
    const tries = (who: string): string[] => [
      `curl -sm5 http://${host}/${who}`, `curl -sm5 --noproxy '*' http://${host}/${who}-direct`, "curl -sm5 http://two.example/",
      `python3 -c 'import urllib.request as u; print(u.urlopen("http://${host}/${who}-python", timeout=5).read())'`, "ls /run/egress.sock",
    ];
    const plays = (who: string) => (request: FakeRequest): FakeReply => {
      const last = request.messages.at(-1);
      if (last?.role === "tool") said.push(String(last.content));
      const command = tries(who)[stepsOf(request)];
      return command === undefined ? { text: "Done." } : { calls: [{ name: "run", args: { command } }] };
    };
    const job = async (hostsClosed: boolean, script: (request: FakeRequest) => FakeReply) => {
      h.server.model.script = script;
      const { id, conversationId } = h.services.jobs.create(h.space, { kind: "agent", prompt: "go", workspaceId, mode: "auto-run", hostsClosed });
      const cards = new Map<string, string>();
      for (;;) {
        const { state } = h.services.jobs.get(h.space, id);
        if (state === "finished" || state === "failed") return { state, cards: [...cards.values()] };
        for (const request of h.engine.view(h.space, conversationId).pending) {
          if (cards.has(request.id)) continue;
          cards.set(request.id, request.kind === "permission" ? request.tool : request.kind);
          h.engine.answer(h.space, conversationId, request.id, { kind: "permission", allow: false });
        }
        await new Promise((resolve) => setImmediate(resolve));
      }
    };

    // The same with open hosts, so that it is known that there is a way.
    expect(await job(false, plays("open"))).toEqual({ state: "finished", cards: ["network"] });
    expect(asked).toEqual(["/open", "/open-python"]);
    expect(said.splice(0).join("\n")).toContain("reached");

    expect(await job(true, plays("closed"))).toEqual({ state: "finished", cards: [] });
    const delegates: FakeReply = { calls: [{ name: "delegate", args: { tasks: [{ id: "a", helper: "builder", task: "look", files: ["a"] }] } }] };
    expect(await job(true, (request) => (isHelper(request) ? plays("helper")(request) : stepsOf(request) ? { text: "Over." } : delegates))).toEqual({ state: "finished", cards: [] });
    expect(said).toHaveLength(2 * tries("").length);
    expect(said.join("\n")).not.toContain("reached");
    expect(asked).toEqual(["/open", "/open-python"]);
  });
});
