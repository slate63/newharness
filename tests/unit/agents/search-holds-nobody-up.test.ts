import { expect, it, vi } from "vitest";
import { TestClient } from "../../fixtures/client.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";
import { enginesOf } from "../../../packages/core/src/workspace/engines/engines.ts";
import { sandboxSource } from "../../../packages/core/src/workspace/engines/sandbox.ts";

/** Both tests are about a server without the command sandbox. A Linux machine may have one, and then lacks the program that searches in it. */
const withoutSandbox = (server: TestServer): void => enginesOf(server.core.services).set("sandbox", sandboxSource(() => ({ available: false, reason: "test" })));

it("answers everyone else while a search with a pattern that never ends runs", async () => {
  const server = await startTestServer({
    script: (request) => {
      const text = JSON.stringify(request.messages);
      if (!text.includes("look for it")) return { text: "word ".repeat(40), delayMs: 20 };
      return request.messages.some((message) => message.role === "tool") ? { text: "Done." } : { calls: [{ name: "search", args: { mode: "names", pattern: `${"*a".repeat(20)}b` } }] };
    },
  });
  withoutSandbox(server);
  const ada = await server.administrator();
  const bob = new TestClient(server.port);
  try {
    await ada.confirmed("users.create", { username: "bob", password: bob.password, role: "member" });
    await bob.signIn("signin", { username: "bob", password: bob.password });
    await bob.connect();
    const { id: workspaceId } = await ada.call("workspaces.create", { name: "W", kind: "scratch" });
    const { user } = await ada.call("server.info", {});
    const { id } = await ada.call("conversations.create", { kind: "agent", workspaceId });
    const { spaces, workspaces } = server.core.services;
    const space = spaces.get(user.id);
    await workspaces.for(space, space.conversation(id)).writeText("a".repeat(80), "");
    await ada.call("conversations.send", { id, text: "look for it" });
    await expect.poll(async () => JSON.stringify(await ada.call("conversations.open", { id })).includes('"search"'), { timeout: 5000 }).toBe(true);
    // Long enough for the search to have reached the name.
    await new Promise((done) => setTimeout(done, 1000));

    let longest = 0;
    let looking = true;
    const health = (async () => {
      while (looking) {
        const asked = performance.now();
        expect((await bob.http("GET", "/health")).status).toBe(200);
        longest = Math.max(longest, performance.now() - asked);
        await new Promise((done) => setTimeout(done, 25));
      }
    })();
    const chat = await bob.call("conversations.create", { kind: "chat" });
    expect(JSON.stringify((await bob.say(chat.id, "hello")).events)).toContain("word word");
    looking = false;
    await health;
    expect(longest).toBeLessThan(500);
    expect((await ada.call("conversations.open", { id })).conversation.activity).not.toBe("idle");

    const stopped = performance.now();
    await ada.call("conversations.stop", { id });
    await ada.settled(id);
    expect(performance.now() - stopped).toBeLessThan(2000);
  } finally { ada.close(); bob.close(); await server.stop(); }
});

it("does not take part of a folder for a whole skill when its files could not all be listed", async () => {
  const server = await startTestServer();
  withoutSandbox(server);
  const ada = await server.administrator();
  try {
    const { id } = await ada.call("conversations.create", { kind: "chat" });
    const { spaces, workspaces } = server.core.services;
    const space = spaces.get((await ada.call("server.info", {})).user.id);
    const workspace = workspaces.for(space, space.conversation(id));
    await workspace.writeText("draft/SKILL.md", "---\nname: draft\ndescription: A draft.\n---\nText");
    const listed = vi.spyOn(workspace, "search").mockResolvedValueOnce({ hits: ["SKILL.md"], more: false, note: "[Stopped after 10 seconds. Give a path or a simpler pattern.]" });
    await expect(ada.call("skills.stageDraft", { conversationId: id, path: "/workspace/draft" })).rejects.toThrow("could not all be listed");
    listed.mockRestore();
    expect((await ada.call("skills.stageDraft", { conversationId: id, path: "/workspace/draft" })).stagingId).toBeTruthy();
  } finally { ada.close(); await server.stop(); }
});
