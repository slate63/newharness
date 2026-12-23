import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readUserSettings, today, writeUserSettings } from "../../../packages/core/src/storage/settings.ts";
import type { TestClient } from "../../fixtures/client.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

let server: TestServer;
let ada: TestClient;
/** 23:30 on Tuesday in Berlin, 0:30 on Wednesday in Helsinki. */
const lateInBerlin = new Date("2026-12-22T22:30:00Z");
const nextDay = new Date("2026-12-23T09:00:00Z");
beforeAll(async () => {
  server = await startTestServer();
  vi.useFakeTimers({ toFake: ["Date"], now: lateInBerlin });
  ada = await server.administrator();
});
afterAll(async () => { vi.useRealTimers(); ada.close(); await server.stop(); });
beforeEach(() => { vi.setSystemTime(lateInBerlin); });
afterEach(async () => { await ada.call("settings.update", { timeZone: null }); });

const sent = () => server.model.requests.at(-1)?.messages ?? [];
const newChat = async () => (await ada.call("conversations.create", { kind: "chat" })).id;
const space = () => server.core.services.spaces.get(server.core.services.accounts.users()[0]?.id as string);

describe("today's date", () => {
  it.each([["Europe/Berlin", "Today is Tuesday, 2026-12-22."], ["Europe/Helsinki", "Today is Wednesday, 2026-12-23."]])("is told to the model as it is in %s", async (timeZone, line) => {
    await ada.call("settings.update", { timeZone });
    await ada.say(await newChat(), "hello");
    expect(sent().map((message) => message.role)).toEqual(["system", "user"]);
    expect(sent()[1]?.content).toBe(`${line}\n\nhello`);
    expect(sent()[0]?.content).not.toContain("Today is");
  });

  it("stands before what is remembered", async () => {
    const memory = await ada.call("memory.add", { text: "The user grows roses." });
    await ada.call("settings.update", { timeZone: "Europe/Berlin" });
    await ada.say(await newChat(), "roses");
    expect(sent()[1]?.content).toMatch(/^Today is Tuesday, 2026-12-22\.\n\n<memories>/);
    await ada.call("memory.delete", { id: memory.id });
  });

  it("stays as it was in a conversation that goes on the next day, and is new after a summary", async () => {
    await ada.call("settings.update", { timeZone: "Europe/Berlin" });
    const id = await newChat();
    await ada.say(id, "hello");
    const first = structuredClone(sent());
    const tools = JSON.stringify(server.model.requests.at(-1)?.tools);
    vi.setSystemTime(nextDay);
    await ada.say(id, "good morning");
    expect(JSON.stringify(sent().slice(0, first.length))).toBe(JSON.stringify(first));
    expect(JSON.stringify(server.model.requests.at(-1)?.tools)).toBe(tools);
    expect(JSON.stringify(sent())).not.toContain("2026-12-23");

    await ada.call("conversations.compact", { id });
    await ada.settled(id);
    await ada.say(id, "and now?");
    expect(sent()[1]?.content).toMatch(/^Today is Wednesday, 2026-12-23\.\n\n/);
    expect(JSON.stringify(sent())).not.toContain("Today is Tuesday");
  });
});

describe("a person's time zone", () => {
  it("is not chosen at first, and the server's own counts until then", async () => {
    expect((await ada.call("settings.get", {})).timeZone).toBeNull();
    const own = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(today(space(), lateInBerlin)).toEqual({ ...today({ settings: () => ({ ...space().settings(), timeZone: own }) }, lateInBerlin), timeZone: own });
  });
  it("is refused when the system does not know it, and the old one stays", async () => {
    await ada.call("settings.update", { timeZone: "Asia/Tokyo" });
    for (const timeZone of ["Mars/Base", "", "Today is Friday"]) await expect(ada.call("settings.update", { timeZone })).rejects.toMatchObject({ code: "invalid", message: expect.stringContaining("time zone") });
    expect((await ada.call("settings.get", {})).timeZone).toBe("Asia/Tokyo");
    expect(today(space(), lateInBerlin)).toEqual({ date: "2026-12-23", weekday: "Wednesday", timeZone: "Asia/Tokyo" });
  });
  it("gives way to the server's own when the system no longer knows it, and the other settings can still be read and changed", () => {
    const { db } = space();
    const before = readUserSettings(db);
    db.run("UPDATE settings SET value = ? WHERE name = 'preferences'", JSON.stringify({ ...before, timeZone: "Mars/Base" }));
    expect(today(space(), lateInBerlin).timeZone).toBe(new Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(writeUserSettings(db, { theme: "dark" })).toMatchObject({ theme: "dark", timeZone: "Mars/Base" });
  });
});
