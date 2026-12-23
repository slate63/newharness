import type { ConnectorDraft, Service } from "@newharness/protocol";
import { attempt, call } from "../state/calls.ts";
import { strings } from "../strings.ts";
import { ActionButton, Notice } from "../ui/parts.tsx";

const words = strings.services;
export type Instead = NonNullable<ConnectorDraft["instead"]>;

/** Says what does the work of a program that cannot run here, and leads to it where it is a service of the list. */
export function InsteadNotice({ instead: { serviceId, text }, onService }: { instead: Instead; onService: (service: Service) => void }) {
  const open = async (): Promise<void> => {
    const list = await attempt(() => call("connectors.services", {}));
    const service = list?.find(({ id }) => id === serviceId);
    if (service) onService(service);
  };
  return <Notice action={serviceId !== null && <ActionButton small look="primary" action={open}>{words.useService}</ActionButton>}><strong>{words.noPrograms}</strong> {text}</Notice>;
}
