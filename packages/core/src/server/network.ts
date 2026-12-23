import type { ServerSettings } from "@newharness/protocol";
import type { AddressSetting, EgressPolicy, HelperControl, Purpose } from "@newharness/nethelper";

/** Builds the network helper's allow list from what is switched on. A feature adds its row by registering a source. */
export class NetworkPolicy {
  readonly #control: HelperControl;
  readonly #settings: () => ServerSettings;
  readonly #sources: { purpose: Purpose; hosts: () => string[]; own: () => string[] }[] = [];

  constructor(control: HelperControl, settings: () => ServerSettings) { this.#control = control; this.#settings = settings; }
  /** `own`: private hosts that count as listed for this purpose alone. */
  addSource(purpose: Purpose, hosts: () => string[], own: () => string[] = () => []): void { this.#sources.push({ purpose, hosts, own }); }

  current(): EgressPolicy {
    const { offline, allowedPrivate } = this.#settings();
    const hosts: EgressPolicy["hosts"] = {};
    const privateFor: EgressPolicy["privateFor"] = {};
    for (const { purpose, hosts: list, own } of this.#sources) {
      hosts[purpose] = [...(hosts[purpose] ?? []), ...list()];
      const listed = own();
      if (listed.length) privateFor[purpose] = [...(privateFor[purpose] ?? []), ...listed];
    }
    return { offline, allowedPrivate, hosts, privateFor };
  }
  /** Resolves once the helper has the new policy. */
  apply(): Promise<void> { return this.#control.apply(this.current()); }
  /** Lets the server answer at an address of the person's own besides those of the home network. Refused where the address is set at the start. */
  useAddress(setting: AddressSetting): Promise<void> { return this.#control.useAddress(setting); }
  /** What the network this server is in says about a name. Nothing after ten seconds, or while the server is offline. */
  lookup(name: string): Promise<string[]> { return this.#control.lookup(name); }
}
