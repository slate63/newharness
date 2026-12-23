import type { AddressStatus } from "@newharness/protocol";
import { attempt, call } from "./calls.ts";
import { onLeft, onOpened, onPushed } from "./session.ts";
import { createStore } from "./store.ts";

/** How the server is reached, for administrators. Null until it was asked for. */
export const addressStatus = createStore<AddressStatus | null>(null);
onLeft(() => addressStatus.set(null));

export const loadAddress = async (): Promise<void> => addressStatus.set(await call("address.status", {}));
/** Nobody asked for this here, so nobody is told when it fails. */
const again = (): void => { if (addressStatus.get()) void attempt(loadAddress, () => undefined); };
onPushed((event) => { if (event.type === "address.changed") again(); });
onOpened(again);

/** Makes a change. The server answers with how things are after it. */
export async function changeAddress(change: () => Promise<AddressStatus>): Promise<void> {
  addressStatus.set(await change());
}
