import { expect, it } from "vitest";
import { allow, card, chat, results, start } from "../fixtures/assistant.ts";
import { TestClient } from "../fixtures/client.ts";

type All = Awaited<ReturnType<typeof start>>;
/** Makes one change through its card, and gives the card and what the assistant was told. */
async function change({ ada, play }: All, tool: string, args: Record<string, unknown>, values?: Record<string, string>) {
  play({ tool, args });
  const id = await chat(ada);
  await ada.call("conversations.send", { id, text: "go" });
  const request = await card(ada, id);
  await allow(ada, id, request, values);
  return { request, said: results(await ada.settled(id))[0]?.text ?? "" };
}
it("settings changed on a card are told to every page of that person, and to nobody else", async () => {
  const all = await start();
  const { ada, server } = all;
  const { code } = await ada.confirmed("users.invite", { role: "member" });
  const bob = new TestClient(server.port);
  await bob.signIn("invitation", { code, username: "bob", password: bob.password });
  await bob.connect();
  const second = new TestClient(server.port);
  await second.signIn("signin", { username: "ada", password: ada.password });
  await second.connect();
  await change(all, "change_settings", { memory: false });
  for (const client of [ada, second]) expect(client.events.filter((event) => event.type === "settings.changed")).toHaveLength(1);
  await bob.call("settings.get", {});
  expect(bob.events.some((event) => event.type === "settings.changed")).toBe(false);
});
