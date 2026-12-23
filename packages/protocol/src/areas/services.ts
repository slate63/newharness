import { z } from "zod";
import { Connector, ConnectorDraft, ConnectorName } from "../entities.ts";
import { type AccessOf, id, method, none } from "../method.ts";

const Step = z.object({ text: z.string(), url: z.string().optional(), /** A value to copy. `{return}` and `{origin}` are filled in by the server. */ copy: z.string().optional() });
/** A service that is ready to be added. Nothing of it was contacted to show it. */
export const Service = z.object({
  id: z.string(), name: z.string(), category: z.enum(["mail", "files", "notes", "work", "code", "home", "reference"]), summary: z.string(),
  kind: z.enum(["remote", "account"]),
  /** With `{host}` where the person gives the address. A scheme or port the person types replaces the one here. */
  address: z.string(), asksAddress: z.boolean(), /** All it contacts. `{host}` stands for the address the person gives. */ hosts: z.array(z.string()), /** Whether one can be added for everyone. */ shareable: z.boolean(),
  ways: z.array(z.object({ way: z.enum(["register", "own-app", "own-address", "key", "app-password", "none"]), steps: z.array(Step).max(10), wanted: ConnectorDraft.shape.wanted })).min(1),
  access: z.array(z.object({ id: z.enum(["read", "change"]), title: z.string() })).min(1),
  reads: z.array(z.string()), changes: z.array(z.string()), sees: z.string(), /** Where access is taken back at the service. Empty when it names no address for that. */ manageUrl: z.string(),
  /** The day somebody signed in and used it. Empty when nobody has yet. */
  checked: z.string(),
  /** Whether tools of it are known that only look, so that `readWithoutAsking` allows any. */
  quiet: z.boolean().optional(),
  /** Why this person cannot connect it now, or empty. */
  blocked: z.string(),
});
export type Service = z.infer<typeof Service>;
export const AccountPart = z.object({ part: z.enum(["mail", "calendar", "contacts", "files"]), works: z.boolean(), text: z.string() });
export type AccountPart = z.infer<typeof AccountPart>;
export const AddedService = z.object({
  /** Null when nothing was saved. */
  connector: Connector.nullable(), parts: z.array(AccountPart),
  /** A home server showed a certificate of its own. Send `values.certificate` with this hash to agree to it. */
  certificate: z.object({ host: z.string(), sha256: z.string() }).nullable(),
});
export type AddedService = z.infer<typeof AddedService>;
/** One call of a tool. What was sent and what came back stand only in the conversation. */
export const ConnectorCall = z.object({
  id, tool: z.string(),
  /** The one that it was made for, also when a helper made it. Null once that was deleted. */
  conversationId: id.nullable(), title: z.string(),
  at: z.string(), ok: z.boolean(), /** Whether a card came first. */ asked: z.boolean(),
});
export type ConnectorCall = z.infer<typeof ConnectorCall>;

export const servicesMethods = {
  /** What this person's tools of one MCP server were called for, the newest first. `before` is the time of the last one shown. */
  "connectors.history": method(z.object({ id, before: z.string().max(40).optional(), limit: z.number().int().min(1).max(100).default(50) }), z.array(ConnectorCall)),
  /** Whether the model is shown the pictures that the tools of one MCP server return. This person's own choice, on until they change it. */
  "connectors.setPictures": method(z.object({ id, pictures: z.boolean() }), Connector),
  /** Ends a sign-in with the address the browser could not open: all of it, or what follows the question mark. It counts once, for the person who started, within 15 minutes. */
  "connectors.finishSignIn": method(z.object({ id, address: z.string().max(8000) }), Connector),
  /** Ready-made services this person can add. */
  "connectors.services": method(none, z.array(Service)),
  /** Saves one, agrees to its hosts and switches it on, all or nothing. What it contacts comes from the server's list. A sign-in is started after it, with `connectors.signIn`. */
  "connectors.addService": method(z.object({
    serviceId: z.string().max(60), name: ConnectorName, scope: z.enum(["shared", "personal"]), way: z.string().max(40), access: z.enum(["read", "change"]),
    /** Only for a service that asks for it. */
    address: z.string().max(2000).optional(),
    /** What the way wants: `client_id`, `client_secret`, `key`, `email`. For an account `user`, `password`, `calendar_link`, `waitId`, and for another provider its servers. Also `certificate`, once the person agreed to it. */
    values: z.record(z.string().max(60), z.string().max(20_000)),
    /** Allows the tools that are known to only look. */
    readWithoutAsking: z.boolean(),
    /** Administrators: lets the server reach this address in the private network, and lets members use the hosts of the service. */
    allowPrivate: z.boolean().optional(), offerToMembers: z.boolean().optional(),
  }), AddedService),
  /** Asks a Nextcloud for a page where the person agrees. `connectors.addService` with `values.waitId` then ends it, within 20 minutes. */
  "connectors.nextcloudStart": method(z.object({ address: z.string().max(2000), /** Administrators: lets the server reach this address in the private network, only for this. */ allowPrivate: z.boolean().optional() }), z.object({ url: z.string(), waitId: id })),
};
export const servicesAccess = { "connectors.history": "read", "connectors.setPictures": "change", "connectors.finishSignIn": "browser", "connectors.services": "read", "connectors.addService": "change", "connectors.nextcloudStart": "browser" } as const satisfies AccessOf<typeof servicesMethods>;
export const servicesEvents = [] as const;
