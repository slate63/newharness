import { BlockList, isIP, isIPv6 } from "node:net";

const nonPublic = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) nonPublic.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of [
  ["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8],
  ["2001:db8::", 32], ["100::", 64], ["2001::", 32], ["2001:2::", 48], ["2001:10::", 28], ["2001:20::", 28], ["3fff::", 20], ["5f00::", 16],
  // Ranges that a translator in the network turns into IPv4 addresses, which stand at a place only it knows.
  ["64:ff9b:1::", 48], ["::ffff:0:0:0", 96],
] as const) nonPublic.addSubnet(network, prefix, "ipv6");

/** Expands an IPv6 address to its eight 16-bit groups. */
function groups(address: string): number[] {
  let text = address.split("%")[0] ?? "";
  // Callers pass valid addresses only, so each part has at most three digits.
  const dotted = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (dotted) {
    const [a, b, c, d] = dotted.slice(1).map(Number) as [number, number, number, number];
    text = text.slice(0, dotted.index) + ((a << 8) | b).toString(16) + ":" + ((c << 8) | d).toString(16);
  }
  const [head = "", tail] = text.split("::");
  const parse = (part: string) => (part ? part.split(":").map((g) => Number.parseInt(g, 16)) : []);
  const left = parse(head);
  const right = tail === undefined ? [] : parse(tail);
  const middle = tail === undefined ? [] : Array<number>(Math.max(0, 8 - left.length - right.length)).fill(0);
  return [...left, ...middle, ...right];
}

/** The IPv4 address carried inside an IPv6 one (mapped, compatible, NAT64 or 6to4), if any. */
function embeddedIPv4(address: string): string | undefined {
  const g = groups(address);
  const v4 = (high = 0, low = 0) => `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
  const zero = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  if (zero(0, 5) && (g[5] === 0xffff || (g[5] === 0 && (g[6] !== 0 || (g[7] ?? 0) > 1)))) return v4(g[6], g[7]);
  if (g[0] === 0x64 && g[1] === 0xff9b) return v4(g[6], g[7]);
  if (g[0] === 0x2002) return v4(g[1], g[2]);
  return undefined;
}

/** True for loopback, link-local, private and reserved addresses, and for anything that is not an address. */
export function isPrivateAddress(address: string): boolean {
  if (!isIP(address)) return true;
  if (!isIPv6(address)) return nonPublic.check(address, "ipv4");
  const inner = embeddedIPv4(address);
  return nonPublic.check(address.split("%")[0] ?? "", "ipv6") || (inner !== undefined && nonPublic.check(inner, "ipv4"));
}

/** Matches a peer against addresses or CIDR ranges; used for trusted proxies. */
export function addressInRanges(address: string, ranges: readonly string[]): boolean {
  const list = new BlockList();
  for (const range of ranges) {
    const [network = "", prefix] = range.split("/");
    const family = isIPv6(network) ? "ipv6" : "ipv4";
    if (!isIP(network)) continue;
    if (prefix === undefined) list.addAddress(network, family);
    else list.addSubnet(network, Number(prefix), family);
  }
  const plain = isIPv6(address) ? (embeddedIPv4(address) ?? address) : address;
  return isIP(plain) !== 0 && list.check(plain, isIPv6(plain) ? "ipv6" : "ipv4");
}
