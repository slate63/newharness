import { expect, send, test } from "./helpers.ts";

test.use({ timezoneId: "Pacific/Kiritimati" });

test("the assistant is told the day it is where the person's browser is", async ({ admin: page, server }) => {
  const { spaces, accounts } = server.core.services;
  const settings = () => spaces.get(accounts.users()[0]?.id as string).settings();
  await expect.poll(() => settings().timeZone).toBe("Pacific/Kiritimati");
  await send(page, "Hello");
  await expect.poll(() => server.model.requests.length).toBe(1);
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Pacific/Kiritimati", dateStyle: "short" }).format(new Date());
  expect(JSON.stringify(server.model.requests[0]?.messages[1])).toContain(`, ${day}.`);
});
