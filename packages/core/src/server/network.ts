import type { ServerSettings } from "@newharness/protocol";
import type { EgressPolicy, HelperControl, Purpose } from "@newharness/nethelper";

/** Builds the network helper's allow list from what is switched on. A feature adds its row by registering a source. */
export class NetworkPolicy {
  readonly #control: HelperControl;
  readonly #settings: () => ServerSettings;
  readonly #sources: { purpose: Purpose; hosts: () => string[]; own: () => string[] }[] = [];

  constructor(control: HelperControl, settings: () => ServerSettings) { this.#control = control; this.#settings = settings; }
  /** `own`: private hosts that count as listed for this purpose alone. */
  addSource(purpose: Purpose, hosts: () => string[], own: () => string[] = () => []): void { this.#sources.push({ purpose, hosts, own }); }

  current(): EgressPolicy & { privateFor: Partial<Record<Purpose, string[]>> } {
    const { offline, allowedPrivate } = this.#settings();
    const hosts: EgressPolicy["hosts"] = {};
    const privateFor: Partial<Record<Purpose, string[]>> = {};
    for (const { purpose, hosts: list, own } of this.#sources) {
      hosts[purpose] = [...(hosts[purpose] ?? []), ...list()];
      const listed = own();
      if (listed.length) privateFor[purpose] = [...(privateFor[purpose] ?? []), ...listed];
    }
    return { offline, allowedPrivate, hosts, privateFor };
  }
  /** Resolves once the helper has the new policy. */
  apply(): Promise<void> { return this.#control.apply(this.current()); }
}
