import { Address } from "../../packages/core/src/address/address.ts";
import { Checks } from "../../packages/core/src/address/check.ts";
import { addressHandlers } from "../../packages/core/src/address/handlers.ts";
import { type ProposedAddress, readAddress, type SavedAddress, writeAddress } from "../../packages/core/src/address/store.ts";
import { NameWay } from "../../packages/core/src/address/way-name.ts";
import type { Notice } from "../../packages/core/src/notices/notices.ts";
import type { Caller, Services } from "../../packages/core/src/server/services.ts";
import { FileSecretStore, SERVER_OWNER } from "../../packages/core/src/storage/secrets.ts";
import { readServerSettings, writeServerSettings } from "../../packages/core/src/storage/settings.ts";
import type { AddressSetting, Purpose } from "../../packages/nethelper/src/index.ts";
import type { MethodName, Params } from "../../packages/protocol/src/index.ts";
import { FakeAuthority } from "./fake-authority.ts";
import { FakeNameService } from "./fake-name-service.ts";
import { createHarness } from "./harness.ts";

export const minute = 60_000, day = 24 * 3600_000;

/** The way with a name on pretended services. Time passes only by `later`, for which the test sets a clock of its own. */
export async function nameWay(setTime: (at: number) => void) {
  const h = await createHarness();
  const authority = new FakeAuthority(), names = new FakeNameService(authority);
  const secrets = new FileSecretStore(h.dir), told: AddressSetting[] = [], notices: Notice[] = [], purposes = new Set<Purpose>();
  const services = {
    config: { homeNetwork: true, log: (line: string) => h.log.push(line) }, db: h.server, spaces: h.spaces, secrets, bus: { toUser: () => undefined },
    accounts: { users: () => [{ id: "ada", role: "administrator", disabled: false }, { id: "bob", role: "member", disabled: false }, { id: "eve", role: "administrator", disabled: true }], sessions: () => [], audit: () => undefined },
    engine: { notices: { tell: (space: { id: string }, notice: Notice) => { if (space.id !== "ada") throw new Error("Only the administrator is told."); notices.push(notice); } } },
    network: { useAddress: async (setting: AddressSetting) => { told.push(setting); }, apply: async () => undefined },
    fetchFor: (purpose: Purpose) => { purposes.add(purpose); return names.fetch; },
  } as unknown as Services;
  h.ada.updateSettings({ timeZone: "UTC" });
  const start = () => { const address = new Address(services); return { address, way: new NameWay(services, address, authority.directory) }; };
  let running = start();
  const caller = { origin: "http://192.168.1.20:8080", user: { id: "ada", username: "ada" }, sessionId: "s" } as unknown as Caller;
  const call = async (method: MethodName, params: object) => addressHandlers(running.address, new Checks(), { name: running.way })[method]?.run(params as never, caller, services);
  const entered: Extract<Params<"address.propose">, { way: "name" }> = { way: "name", service: "duckdns", name: "ada", token: names.token, home: "192.168.1.20", acceptTerms: true };
  return {
    h, authority, names, secrets, told, notices, purposes, call, entered,
    look: () => running.way.look(), hosts: () => running.way.hosts(),
    later: async (ms: number) => { setTime(Date.now() + ms); await running.way.look(); },
    /** As if the server had been started again: only what was saved is left. */
    restart: () => { running.way.close(); running.address.close(); running = start(); },
    propose: async (change: Partial<typeof entered> = {}) => { await call("address.propose", { ...entered, ...change }); await running.way.look(); },
    current: () => readAddress(h.server).current as SavedAddress, proposed: () => readAddress(h.server).proposed as ProposedAddress,
    /** Takes a finished proposal into use, as after a check that passed. */
    use: async () => {
      const { proposed } = readAddress(h.server);
      writeAddress(h.server, { proposed: { ...proposed!, checks: (["secure", "socket", "cookie", "worker"] as const).map((id) => ({ id, ok: true, problem: "" })) } });
      await call("address.use", { trustProxy: false });
    },
    secret: (name: string) => secrets.get(SERVER_OWNER, name),
    offline: (offline: boolean) => writeServerSettings(h.server, { ...readServerSettings(h.server), offline }),
    close: () => { running.way.close(); running.address.close(); h.spaces.close(); h.tables.close(); },
  };
}
