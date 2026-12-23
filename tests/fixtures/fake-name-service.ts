import type { Fetch } from "../../packages/runtime/src/index.ts";
import type { FakeAuthority } from "./fake-authority.ts";

type CloudRecord = { id: string; type: string; name: string; content: string; ttl: number; proxied: boolean; comment: string | null };

/**
 * DuckDNS and Cloudflare for tests, as their pages describe them. They answer `fetch` themselves, so nothing is connected to. A proof that is written
 * here is seen by the authority given, whose own requests are passed on to it.
 */
export class FakeNameService {
  readonly authority: FakeAuthority;
  /** The only token that is taken. */
  readonly token = "11112222-3333-4444-5555-666677778888";
  /** The names in the account at DuckDNS, with where each leads. */
  readonly ducks = new Map<string, { ip: string; ipv6: string; txt: string }>([["ada", { ip: "203.0.113.9", ipv6: "", txt: "" }]]);
  readonly zones = [{ id: "a1", name: "example.com", status: "active" }];
  readonly records: CloudRecord[] = [];
  /** What was done, in order and without the token. */
  readonly done: string[] = [];
  /** Whether what is written can be seen by others already. */
  publishes = true;
  /** Fails in place of answering: with an error of the connection, or with this answer. */
  fails: Error | ((url: string) => Response) | undefined;
  #count = 0;
  constructor(authority: FakeAuthority) { this.authority = authority; }

  /** Makes everything visible that was written meanwhile. */
  publish(): void {
    const seen = this.authority.records;
    seen.clear();
    for (const [name, { txt }] of this.ducks) if (txt) seen.set(`_acme-challenge.${name}.duckdns.org`, [txt]);
    for (const { type, name, content } of this.records) if (type === "TXT") seen.set(name, [...(seen.get(name) ?? []), content.replace(/^"|"$/g, "")]);
  }

  readonly fetch: Fetch = async (address, init = {}) => {
    const url = new URL(address);
    if (url.origin === this.authority.origin) return this.authority.fetch(address, init);
    if (this.fails instanceof Error) throw this.fails;
    if (this.fails) return this.fails(address);
    if (!init.headers?.["user-agent"]) throw new Error("The program does not say its name.");
    let answer: Response;
    if (url.origin === "https://www.duckdns.org" && url.pathname === "/update") answer = new Response(this.#duck(url.searchParams) ? "OK" : "KO");
    else if (url.origin === "https://api.cloudflare.com") answer = this.#cloud(url, init);
    else throw new Error(`The test asked ${url.origin}, which is no name service.`);
    if (this.publishes) this.publish();
    return answer;
  };

  #duck(asked: URLSearchParams): boolean {
    const duck = this.ducks.get(asked.get("domains") ?? "");
    if (!duck || asked.get("token") !== this.token) return false;
    const clears = asked.get("clear") === "true", txt = asked.get("txt");
    if (txt !== null) {
      duck.txt = clears ? "" : txt;
      this.done.push(clears ? "txt cleared" : "txt written");
    } else if (clears) [duck.ip, duck.ipv6] = ["", ""];
    else {
      duck.ip = asked.get("ip") ?? duck.ip;
      duck.ipv6 = asked.get("ipv6") ?? duck.ipv6;
      this.done.push(`leads to ${asked.get("ip") ?? asked.get("ipv6")}`);
    }
    return true;
  }

  #cloud(url: URL, { method = "GET", headers = {}, body }: NonNullable<Parameters<Fetch>[1]>): Response {
    const say = (status: number, result: unknown) => Response.json({ success: status === 200, errors: status === 200 ? [] : [{ code: 1000, message: "no" }], messages: [], result }, { status });
    if (headers.authorization !== `Bearer ${this.token}`) return say(403, null);
    const [, zone, id] = /^\/client\/v4\/zones(?:\/(\w+)\/dns_records(?:\/(\w+))?)?$/.exec(url.pathname) ?? [];
    const name = url.searchParams.get("name");
    if (!zone) return say(200, this.zones.filter((one) => one.name === name));
    if (method === "GET") return say(200, this.records.filter((one) => one.name === name));
    const at = this.records.findIndex((one) => one.id === id);
    if (method === "DELETE") {
      const [gone] = this.records.splice(at, 1);
      this.done.push(`${gone?.type} ${gone?.name} deleted`);
      return Response.json({ result: { id } });
    }
    const { comment = null, ...sent } = JSON.parse(String(body)) as Omit<CloudRecord, "id">;
    const record = { ...sent, comment, id: id ?? `r${++this.#count}` };
    if (method === "PUT") this.records[at] = record; else this.records.push(record);
    this.done.push(record.type === "TXT" ? "txt written" : `${record.name} leads to ${record.content}`);
    return say(200, record);
  }
}
