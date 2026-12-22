import { readable } from "./characters.ts";

const mostLinks = 300, longestAddress = 2000, longestDescription = 300;

/** The links of one page. The model sees only their numbers, the addresses are kept beside the page. */
export class PageLinks {
  readonly addresses: string[] = [];
  readonly #numbers = new Map<string, number>();
  readonly #page: string;
  readonly #base: string;
  readonly #number: number;

  constructor(address: string, number: number, base?: string) {
    this.#page = address;
    this.#base = base !== undefined && URL.canParse(base, address) ? new URL(base, address).href : address;
    this.#number = number;
  }

  /** The full address a link leads to, or nothing when it does not lead to another page of the web. */
  resolve(target: string): string | undefined {
    if (target.length > longestAddress || !URL.canParse(target, this.#base)) return undefined;
    const url = new URL(target, this.#base);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.href.length > longestAddress) return undefined;
    if (url.hash && url.href.split("#", 1)[0] === this.#page.split("#", 1)[0]) return undefined;
    return url.href;
  }

  /** A link in Markdown, or only its words when it leads nowhere or the page has too many. */
  write(words: string, target: string): string {
    const text = words.replace(/\s+/g, " ").trim().replace(/^#{1,6} /, "");
    const address = text ? this.resolve(target) : undefined;
    if (address === undefined) return text;
    let number = this.#numbers.get(address);
    if (number === undefined) {
      if (this.addresses.length >= mostLinks) return text;
      number = this.addresses.push(address);
      this.#numbers.set(address, number);
    }
    return `[${text}](/web/${this.#number}/${number})`;
  }
}

/** What stands in the place of a picture. Brackets in the description could pass for a link. */
export function picture(description: string): string {
  const words = readable(description).replace(/\s+/g, " ").trim().replace(/\[/g, "(").replace(/\]/g, ")");
  return words ? `[picture: ${words.length > longestDescription ? `${words.slice(0, longestDescription).toWellFormed()}…` : words}]` : "";
}
