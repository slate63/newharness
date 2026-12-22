import robotsParser from "robots-parser";

const agent = "newharness", keptFor = 24 * 60 * 60 * 1000, mostHosts = 1000;
/** All kept files together, in characters. A thousand of the largest would fill the memory. */
const mostText = 20_000_000;
/** The file counts for a host, whether it was read with or without encryption, so the paths are compared under a name of no meaning. */
const place = "https://site.invalid";

/** The rules of the file that concern this app or everybody. Read as they stand, a file with thousands of names above thousands of rules would fill the memory. */
function rulesFor(text: string): string {
  const lines: string[] = [];
  let names = new Set<string>(), hasRules = false;
  for (const line of text.split(/\r\n?|\n/)) {
    const plain = line.split("#", 1)[0] ?? "", colon = plain.indexOf(":");
    const key = plain.slice(0, Math.max(colon, 0)).trim().toLowerCase(), value = plain.slice(colon + 1).trim();
    if (key === "user-agent") {
      if (hasRules) { names = new Set(); hasRules = false; }
      const name = value.startsWith("*") ? "*" : /^[a-z_-]+/.exec(value.toLowerCase())?.[0];
      if ((name === "*" || name === agent) && !names.has(name)) { names.add(name); lines.push(`user-agent:${name}`); }
    } else if (key === "allow" || key === "disallow") {
      hasRules = true;
      if (names.size > 0) lines.push(`${key}:${value}`);
    }
  }
  return lines.join("\n");
}

type Kept = { until: number; /** Null when nothing may be read. */ rules: string | null };

/** What sites say in their `robots.txt` about programs that read them. */
export class Robots {
  /** In the order in which they were read. */
  readonly #kept = new Map<string, Kept>();
  readonly #asking = new Map<string, Promise<void>>();
  #size = 0;

  /** Whether the page may be read. `get` follows redirects itself. When it fails, the answer is no and nothing is kept. */
  async allows(address: string, get: (address: string) => Promise<{ status: number; text: string }>): Promise<boolean> {
    const url = new URL(address);
    let kept = this.#find(url.host);
    for (let asking = this.#asking.get(url.host); !kept && asking; asking = this.#asking.get(url.host)) { await asking; kept = this.#find(url.host); }
    kept ??= await this.#ask(url, get);
    return typeof kept?.rules === "string" && robotsParser(`${place}/robots.txt`, kept.rules).isAllowed(`${place}${url.pathname}${url.search}`, agent) === true;
  }

  #find(host: string): Kept | undefined {
    const kept = this.#kept.get(host);
    if (kept && kept.until <= Date.now()) { this.#remove(host); return undefined; }
    return kept;
  }
  #remove(host: string): void {
    this.#size -= this.#kept.get(host)?.rules?.length ?? 0;
    this.#kept.delete(host);
  }

  async #ask(url: URL, get: (address: string) => Promise<{ status: number; text: string }>): Promise<Kept | undefined> {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#asking.set(url.host, promise);
    try {
      const { status, text } = await get(`${url.origin}/robots.txt`);
      const rules = status >= 200 && status < 300 ? rulesFor(text) : status >= 400 && status < 500 ? "" : null;
      const kept = { until: Date.now() + keptFor, rules };
      this.#kept.set(url.host, kept);
      this.#size += rules?.length ?? 0;
      for (const oldest of this.#kept.keys()) {
        if (this.#kept.size <= mostHosts && this.#size <= mostText) break;
        this.#remove(oldest);
      }
      return kept;
    } catch {
      return undefined;
    } finally {
      this.#asking.delete(url.host);
      resolve();
    }
  }
}
