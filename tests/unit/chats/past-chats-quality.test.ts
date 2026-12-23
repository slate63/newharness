import { afterAll, expect, it } from "vitest";
import { searchPast } from "../../../packages/core/src/chats/past.ts";
import { askedOn, pastChats, pastQuestions, writeChat } from "../../fixtures/past-chats.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

let server: TestServer | undefined;
afterAll(async () => { await server?.stop(); });

it("finds the chat that is meant among the first five of 200, for at least 17 of 20 questions", async () => {
  server = await startTestServer();
  await server.administrator();
  const { services } = server.core;
  const space = services.spaces.get(services.accounts.users()[0]?.id as string);
  space.updateSettings({ timeZone: "Europe/Berlin" });
  expect(pastChats).toHaveLength(200);
  expect(pastQuestions).toHaveLength(20);
  space.db.transaction(() => { for (const chat of pastChats) writeChat(space, chat); });
  const asking = writeChat(space, { at: askedOn.toISOString(), said: ["What did we say?"] });
  const missed = pastQuestions.flatMap(({ query, title }) => {
    const found = searchPast(services, space, asking, query, askedOn).chats.map((chat) => chat.title);
    return found.includes(title) ? [] : [`${query}: ${found.join(", ") || "nothing"}`];
  });
  expect(missed.length, missed.join("\n")).toBeLessThanOrEqual(3);
});
