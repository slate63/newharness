import { z } from "zod";
import { type AccessOf, method, none } from "../method.ts";

/** How an https address comes about: with a name and a certificate the server gets itself, by a proxy in front, or with an authority of one's own. */
export const AddressWay = z.enum(["name", "front", "own"]);
export type AddressWay = z.infer<typeof AddressWay>;
/** Who keeps the name for the way `name`. */
export const NameService = z.enum(["duckdns", "desec", "cloudflare"]);
export type NameService = z.infer<typeof NameService>;
/**
 * One thing that was tried at a new address. `lookup`: this server finds the name. The others were tried by the browser that opened the link: `secure`
 * it counts the page as safe, `socket` live updates arrive, `cookie` it keeps and sends one, `worker` it trusts the certificate. `ok` is null while nobody knows.
 */
export const AddressCheck = z.object({ id: z.enum(["lookup", "secure", "socket", "cookie", "worker"]), ok: z.boolean().nullable(), problem: z.string() });
export type AddressCheck = z.infer<typeof AddressCheck>;

export const AddressStatus = z.object({
  /** The address the person who asks is using. Where it was set at the start of the server, it is that one. */
  here: z.object({ url: z.string(), secure: z.boolean() }),
  /** The one set while the server runs. `home`: the private address its name leads to. */
  current: z.object({ url: z.string(), way: AddressWay, until: z.string().nullable(), renewsAt: z.string().nullable(), problem: z.string(), home: z.string().nullable() }).nullable(),
  /** One that is being tried, for a day at most. The one in use goes on working meanwhile. */
  proposed: z.object({
    url: z.string(), way: AddressWay, step: z.enum(["name", "proof", "certificate", "check", "failed"]), problem: z.string(), checks: z.array(AddressCheck),
    /** The address the check came from, where it may be offered as the person's proxy. */
    proxy: z.string().nullable(),
  }).nullable(),
  /** Whether the server also answers without encryption. */
  plain: z.boolean(),
  /** Set where the server is started. Then nothing can be changed here. */
  fixedByEnvironment: z.boolean(),
  /** The terms that were accepted, by their address. */
  terms: z.string().nullable(),
  /** SHA-256 of the certificate of one's own authority, which `/certificate.crt` gives. While one is being tried, it is that one. */
  fingerprint: z.string().nullable(),
});
export type AddressStatus = z.infer<typeof AddressStatus>;

export const addressMethods = {
  "address.status": method(none, AddressStatus),
  /** Begins to try an address. It takes the place of one that was being tried, never of the one in use. */
  "address.propose": method(z.discriminatedUnion("way", [
    z.object({ way: z.literal("name"), service: NameService, name: z.string().max(253), token: z.string().min(1).max(500), home: z.string().max(45), acceptTerms: z.literal(true) }),
    z.object({ way: z.literal("front"), url: z.string().max(300) }),
    z.object({ way: z.literal("own"), names: z.array(z.string().max(253)).min(1).max(5) }),
  ]), AddressStatus),
  /** A link to open on the device that shall use the address. It ends the one before. */
  "address.startCheck": method(none, z.object({ link: z.string(), expiresAt: z.string() })),
  /** Takes the address that is being tried into use, once its check has passed. `trustProxy`: the `proxy` of the status may say where requests came from. */
  "address.use": method(z.object({ trustProxy: z.boolean() }), AddressStatus),
  /** Lets the name lead to another private address. */
  "address.setHome": method(z.object({ home: z.string().max(45) }), AddressStatus),
  "address.renew": method(none, AddressStatus),
  /** Gives up the address that is being tried, or without one the address in use. The second happens two seconds after the answer. */
  "address.remove": method(none, AddressStatus),
  /** Whether the server also answers without encryption. It can be switched off only from a page at the address in use. */
  "address.setPlain": method(z.object({ allowed: z.boolean() }), AddressStatus),
};
/** With another address a program could lead everybody elsewhere, or lock them out. */
export const addressAccess = {
  "address.status": "read", "address.propose": "browser", "address.startCheck": "browser", "address.use": "browser", "address.setHome": "browser",
  "address.renew": "browser", "address.remove": "browser", "address.setPlain": "browser",
} as const satisfies AccessOf<typeof addressMethods>;
/** Sent to administrators only. */
export const addressEvents = [z.object({ type: z.literal("address.changed") })] as const;

const checkToken = z.string().min(1).max(100);
/** What the page of the check sends to `POST /api/address-check`, before any sign-in. The first sets a cookie, the second says what the browser found. */
export const AddressCheckRequest = z.discriminatedUnion("step", [
  z.object({ token: checkToken, step: z.literal("start") }),
  z.object({ token: checkToken, step: z.literal("report"), secure: z.boolean(), socket: z.boolean(), worker: z.boolean() }),
]);
export type AddressCheckRequest = z.infer<typeof AddressCheckRequest>;
export const AddressCheckAnswer = z.object({ checks: z.array(AddressCheck) });
export type AddressCheckAnswer = z.infer<typeof AddressCheckAnswer>;
