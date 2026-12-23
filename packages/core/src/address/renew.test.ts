import { X509Certificate } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { day, nameWay } from "../../../../tests/fixtures/name-way.ts";

const look = 30_000;
let w: Awaited<ReturnType<typeof nameWay>>, first: string;
const orders = () => w.authority.requests.filter(({ path }) => path === "/new-order").length;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-10T10:00:00Z") });
  w = await nameWay((at) => vi.setSystemTime(at));
  w.authority.lifeDays = 45;
  await w.propose();
  await w.later(look);
  await w.later(look);
  await w.use();
  first = w.current().certificate!;
  // The authority forgets what was proved, as after a month.
  w.authority.remembers = false;
});
afterEach(() => { w.close(); vi.useRealTimers(); });
const days = async (count: number) => { for (let each = 0; each < count; each++) await w.later(day); };
const finish = async () => { await w.later(look); await w.later(look); };

it("renews when the authority says so, and not a day before", async () => {
  w.authority.renewalWindow = { start: new Date(Date.now() + 1.5 * day).toISOString(), end: new Date(Date.now() + 3 * day).toISOString() };
  await days(1);
  expect(orders()).toBe(1);
  expect(w.current().renewsAt).toBe(w.authority.renewalWindow.start);
  await days(1);
  expect(orders()).toBe(2);
  const { url } = w.current();
  await finish();
  expect(w.current().certificate).not.toBe(first);
  expect(w.current()).toMatchObject({ url, problem: "", way: "name" });
  expect(w.current().work).toBeUndefined();
  expect(w.told.at(-1)?.tls).toEqual({ cert: w.current().certificate, key: w.secret("address-key") });
  expect(w.authority.accounts).toBe(1);
});

it("renews once a third of the life is left when the authority says nothing", async () => {
  await days(29);
  expect(orders()).toBe(1);
  await days(1);
  expect(orders()).toBe(2);
  // The old one is shown until the new one is there.
  expect(w.current().certificate).toBe(first);
  await finish();
  expect(w.current().certificate).not.toBe(first);
  expect(w.notices).toEqual([]);
});

it("tells administrators once a day when it fails and a sixth of the life is left", async () => {
  await days(29);
  w.names.ducks.clear();
  await days(8);
  expect(w.current()).toMatchObject({ certificate: first, problem: "DuckDNS did not accept the token. Copy it again from its page." });
  expect(w.notices).toEqual([]);
  await days(1);
  // Seven and a half days before the end.
  expect((new X509Certificate(first).validToDate.getTime() - Date.now()) / day).toBeLessThanOrEqual(7.5);
  expect(w.notices).toEqual([{ kind: "server", title: "NewHarness", state: "The certificate ends on 24 February and could not be renewed: DuckDNS did not accept the token. Copy it again from its page.", text: "" }]);
  w.restart();
  await w.look();
  expect(w.notices).toHaveLength(1);
  await days(2);
  expect(w.notices).toHaveLength(3);
  // The token is kept, because the service may be the one that was wrong.
  expect(w.secret("address-token")).toBe(w.names.token);
});

it("asks nobody in offline mode, says so, and goes on after it", async () => {
  await days(29);
  w.offline(true);
  const asked = w.authority.requests.length;
  await days(8);
  expect(w.current().problem).toBe("Offline mode stops renewal. The certificate ends on 24 February.");
  expect(w.notices).toEqual([]);
  await days(1);
  expect(w.notices.map(({ state }) => state)).toEqual(["Offline mode stops renewal. The certificate ends on 24 February."]);
  expect(w.authority.requests).toHaveLength(asked);
  w.offline(false);
  await w.later(3_600_000);
  await finish();
  expect(w.current().certificate).not.toBe(first);
  expect(w.current().problem).toBe("");
});

it("renews by hand at any time", async () => {
  await w.call("address.renew", {});
  expect(orders()).toBe(2);
  await finish();
  expect(w.current().certificate).not.toBe(first);
});

it("goes on after a restart in the middle", async () => {
  await days(30);
  await w.later(look);
  w.restart();
  await w.later(look);
  expect(w.current().certificate).not.toBe(first);
  expect(orders()).toBe(2);
});
