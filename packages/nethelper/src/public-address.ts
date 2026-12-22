import { isIP } from "node:net";
import { addressInRanges, isPrivateAddress } from "./addresses.ts";

export type PublicAddress = { ok: true; origin: string; hosts: string[] } | { ok: false; reason: string };

/**
 * Whether a host name, without its port, can only be meant for a home network: a private address, a bare name such as `nas`, or a name under
 * an ending that public DNS does not have. A web page elsewhere cannot make a browser send one of these, which stops DNS rebinding.
 */
export function isHomeHost(host: string): boolean {
  // A browser always sends the plain spelling, so any other is refused.
  if (!URL.canParse(`http://${host}`) || new URL(`http://${host}`).host !== host) return false;
  const address = host.replace(/^\[|\]$/g, "");
  if (isIP(address)) return isPrivateAddress(address);
  return /^[a-z0-9_-]+$/.test(host) || /^([a-z0-9_-]+\.)+(local|lan|home|internal|home\.arpa|localhost)$/.test(host);
}

/** With a public address set, plain HTTP is served only when that is `localhost`. */
export function checkPublicAddress(input: {
  publicUrl: string; panelUrl?: string; hasCertificate: boolean; trustedProxies: readonly string[];
}): PublicAddress {
  if (!URL.canParse(input.publicUrl)) return { ok: false, reason: `The public address "${input.publicUrl}" is not a URL.` };
  const url = new URL(input.publicUrl);
  const bad = input.trustedProxies.find((range) => !isIP(range.split("/")[0] ?? "") || !addressInRanges(range.split("/")[0] ?? "", [range]));
  if (bad) return { ok: false, reason: `The trusted proxy "${bad}" is not an address or range.` };
  const hosts = [url.hostname.replace(/^\[|\]$/g, "")];
  if (input.panelUrl) {
    if (!URL.canParse(input.panelUrl)) return { ok: false, reason: `The side-panel address "${input.panelUrl}" is not a URL.` };
    hosts.push(new URL(input.panelUrl).hostname);
  }
  if (url.hostname === "localhost" && url.protocol === "http:") return { ok: true, origin: url.origin, hosts };
  if (url.protocol !== "https:") {
    return { ok: false, reason: "Any public address other than http://localhost must start with https://. To use the server on your home network without a certificate, leave NH_PUBLIC_URL out." };
  }
  if (!input.hasCertificate && input.trustedProxies.length === 0) {
    return { ok: false, reason: `The public address is ${url.origin}, so the server needs a certificate or a named trusted proxy.` };
  }
  return { ok: true, origin: url.origin, hosts };
}
