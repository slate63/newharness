import { isIP } from "node:net";
import { addressInRanges } from "./addresses.ts";

export type PublicAddress = { ok: true; origin: string; hosts: string[] } | { ok: false; reason: string };

/** Plain HTTP is served only when the configured public address is `localhost`. */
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
    return { ok: false, reason: "Any public address other than http://localhost must start with https://." };
  }
  if (!input.hasCertificate && input.trustedProxies.length === 0) {
    return { ok: false, reason: `The public address is ${url.origin}, so the server needs a certificate or a named trusted proxy.` };
  }
  return { ok: true, origin: url.origin, hosts };
}
