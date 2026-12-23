import type { Connector, ConnectorDraft, ServerTransport } from "@newharness/protocol";

/** One value that a server from a workspace's file wants. `kept`: it was given before, and adding the server again keeps it. */
export type ServerField = ConnectorDraft["wanted"][number] & { kept: boolean };

/** By name. A map, because the file chooses the names, and one could be `constructor`. */
export type Typed = ReadonlyMap<string, string>;

const textsOf = (transport: ServerTransport): string[] => (transport.type === "remote" ? [transport.url, ...Object.values(transport.headers)] : [transport.command, ...transport.args, ...Object.values(transport.environment)]);
/** What a definition cannot do without. */
const requiredBy = (transport: ServerTransport): Set<string> => new Set([...(transport.type === "remote" ? transport.secretHeaders : transport.secretEnvironment), ...textsOf(transport).flatMap((text) => [...text.matchAll(/\$\{([A-Za-z_]\w*)\}/g)].map((match) => match[1] ?? ""))]);

/** The server deletes everything that was given for another scheme, host or port. Where a value stands in the address, only the server knows whether it is another. */
function isSameService(before: ServerTransport, now: ServerTransport): boolean {
  if (before.type === "program" || now.type === "program") return before.type === now.type;
  return ![before.url, now.url].some((url) => url.includes("${") || !URL.canParse(url)) && new URL(before.url).origin === new URL(now.url).origin;
}

/** What to ask for. In doubt a value counts as not kept, so that nobody is told it is there when it is not. */
export function fieldsOf({ transport, wanted }: ConnectorDraft, added: { transport: Connector["transport"]; missingValues: string[] } | undefined): ServerField[] {
  const before = added && (added.transport.type === "remote" || added.transport.type === "program") && isSameService(added.transport, transport) ? requiredBy(added.transport) : new Set<string>();
  return wanted.map((value) => ({ ...value, kept: value.required && before.has(value.name) && !added?.missingValues.includes(value.name) }));
}

export const isNeeded = ({ name, required, kept }: ServerField, typed: Typed): boolean => required && !kept && !typed.get(name)?.trim();

/** What was typed, and else the value that the file has and the field shows. A secret one of the file never comes to the page: the server takes it. */
export const answersOf = (fields: ServerField[], typed: Typed): Record<string, string> =>
  Object.fromEntries(fields.flatMap(({ name, initial }) => { const text = typed.get(name) || initial; return text ? [[name, text]] : []; }));
