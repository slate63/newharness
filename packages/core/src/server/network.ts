import type { ServerSettings } from "@newharness/protocol";
import type { EgressPolicy, HelperControl, Purpose } from "@newharness/nethelper";

/** Builds the network helper's allow list from what is switched on. A feature adds its row by registering a source. */
export class NetworkPolicy {
  readonly #control: HelperControl;
  readonly #settings: () => ServerSettings;
  readonly #sources: { purpose: Purpose; hosts: () => string[] }[] = [];

  constructor(control: HelperControl, settings: () => ServerSettings) { this.#control = control; this.#settings = settings; }
  addSource(purpose: Purpose, hosts: () => string[]): void { this.#sources.push({ purpose, hosts }); }

  current(): EgressPolicy {
    const { offline, allowedPrivate } = this.#settings();
    const hosts: EgressPolicy["hosts"] = {};
    for (const source of this.#sources) hosts[source.purpose] = [...(hosts[source.purpose] ?? []), ...source.hosts()];
    return { offline, allowedPrivate, hosts };
  }
  /** Resolves once the helper has the new policy. */
  apply(): Promise<void> { return this.#control.apply(this.current()); }
}
