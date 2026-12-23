import type { NameService } from "@newharness/protocol";
import type { Fetch } from "@newharness/runtime";
import { z } from "zod";
import { UserError } from "../errors.ts";
import { secondsToWait } from "../online/fetch-page.ts";
import { isCertifiable } from "./openssl.ts";

/**
 * What a name service does for a certificate. `point` lets the name lead to the server at home, `prove` puts the one value where the certificate
 * authority looks for it, in place of the one before, and `clear` takes it away again.
 */
export type NameWork = { hosts: string[]; point: (name: string, home: string) => Promise<void>; prove: (name: string, value: string) => Promise<void>; clear: (name: string) => Promise<void> };

/** `token`: the service did not take it. `wait`: ask again after `until`. `refused`: asking the same again does not help. Its words are for a person and never hold the token. */
export class NameError extends Error {
  readonly reason: "token" | "wait" | "unreachable" | "refused";
  readonly until: Date | undefined;
  constructor(reason: NameError["reason"], message: string, until?: Date) { super(message); this.reason = reason; this.until = until; }
}

type Tools = { token: string; fetch: Fetch; log: (line: string) => void };
type Service = { title: string; hosts: string[]; /** The full name of what was entered, or why it cannot be used. */ nameOf: (text: string) => string; work: (tools: Tools) => Omit<NameWork, "hosts"> };

const longest = 30_000, mostText = 512 * 1024, usualWait = 3600;

/** One request, and what came back. Nothing about its address is ever repeated, because DuckDNS takes the token as a part of it. */
async function ask(title: string, { fetch, log }: Tools, url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<{ status: number; text: string }> {
  let response: Response, text = "";
  try {
    response = await fetch(url, { ...init, headers: { "user-agent": "NewHarness", ...init.headers }, signal: AbortSignal.timeout(longest) });
    const reader = response.body?.getReader(), decoder = new TextDecoder();
    for (let next = await reader?.read(); next && !next.done; next = await reader?.read()) {
      text += decoder.decode(next.value, { stream: true });
      if (text.length > mostText) { void reader?.cancel().catch(() => undefined); throw new Error("too long"); }
    }
  } catch (error) {
    const { code } = ((error as Error).cause ?? error) as { code?: unknown };
    log(`${title} cannot be reached${typeof code === "string" && /^[A-Z_]{1,40}$/.test(code) ? ` (${code})` : ""}.`);
    throw new NameError("unreachable", `${title} cannot be reached.`);
  }
  const { status } = response;
  if (status < 200 || status >= 300) log(`${title} answered with ${status}.`);
  if (status === 429 || status >= 500) throw new NameError("wait", `${title} asks us to wait.`, new Date(Date.now() + Math.min(secondsToWait(response) ?? usualWait, 24 * 3600) * 1000));
  return { status, text };
}
const badToken = (title: string) => new NameError("token", `${title} did not accept the token. Copy it again from its page.`);

/** https://www.duckdns.org/spec.jsp, read on 2026-12-23. */
const duckdns: Service = {
  title: "DuckDNS", hosts: ["www.duckdns.org:443"],
  nameOf: (text) => {
    const name = /^([a-z0-9-]+)(\.duckdns\.org)?$/.exec(text)?.[1];
    if (!name || !isCertifiable(`${name}.duckdns.org`)) throw new UserError("invalid", "Enter the name as it stands in your DuckDNS account, such as ada.duckdns.org.");
    return `${name}.duckdns.org`;
  },
  work: (tools) => {
    const update = async (name: string, change: Record<string, string>) => {
      const { status, text } = await ask("DuckDNS", tools, `https://www.duckdns.org/update?${new URLSearchParams({ domains: name.replace(/\.duckdns\.org$/, ""), token: tools.token, ...change }).toString()}`);
      const word = text.trim().split(/\s/)[0];
      // It says no more than this, whether the token is wrong or the name is not in the account.
      if (word === "KO" || status === 401 || status === 403) throw badToken("DuckDNS");
      if (status !== 200 || word !== "OK") throw new NameError("refused", "DuckDNS gave an answer that cannot be used.");
    };
    return {
      point: async (name, home) => {
        // A new name leads to the public address it was made from, and one of the other kind would stay beside ours.
        await update(name, { clear: "true" });
        await update(name, { [home.includes(":") ? "ipv6" : "ip"]: home });
      },
      prove: (name, value) => update(name, { txt: value }),
      clear: (name) => update(name, { txt: "", clear: "true" }),
    };
  },
};

const Zones = z.object({ success: z.literal(true), result: z.array(z.object({ id: z.string().regex(/^\w{1,64}$/), name: z.string(), status: z.string().nullish() })) });
const Records = z.object({ success: z.literal(true), result: z.array(z.object({ id: z.string().regex(/^\w{1,64}$/), name: z.string(), type: z.string(), content: z.string().nullish(), comment: z.string().nullish() })) });
/** By this note at a record the server knows its own, so it never changes one that somebody else wrote. */
const mark = "NewHarness";

/** https://developers.cloudflare.com/api/resources/zones/methods/list/ and .../dns/subresources/records/, read on 2026-12-23. */
const cloudflare: Service = {
  title: "Cloudflare", hosts: ["api.cloudflare.com:443"],
  nameOf: (text) => {
    if (!isCertifiable(text) || text.startsWith("*.") || text.split(".").length < 3) throw new UserError("invalid", "Enter a name below your own domain, such as home.example.com. The domain itself stays as it is.");
    return text;
  },
  work: (tools) => {
    let known: { id: string; name: string } | undefined;
    const call = async <T>(method: string, path: string, shape: z.ZodType<T>, body?: object): Promise<T> => {
      const { status, text } = await ask("Cloudflare", tools, `https://api.cloudflare.com/client/v4${path}`, { method, headers: { authorization: `Bearer ${tools.token}`, "content-type": "application/json" }, ...(body && { body: JSON.stringify(body) }) });
      // The list of domains is asked for in one way only, so a refusal there is always about the token.
      if (status === 401 || status === 403 || (path.startsWith("/zones?") && status >= 400)) throw badToken("Cloudflare");
      let answer: unknown;
      try { answer = JSON.parse(text); } catch { answer = undefined; }
      const parsed = shape.safeParse(answer);
      if (status !== 200 || !parsed.success) throw new NameError("refused", `Cloudflare refused to change the name (${status}).`);
      return parsed.data;
    };
    const done = z.object({ success: z.literal(true) }).or(z.object({ result: z.object({ id: z.string() }) }));
    /** The domain a name lies in: the longest one that this token may see. */
    const zoneOf = async (name: string): Promise<{ id: string; name: string }> => {
      if (known && name.endsWith(`.${known.name}`)) return known;
      const parts = name.split(".");
      for (let from = 0; from < parts.length - 1; from++) {
        const domain = parts.slice(from).join(".");
        const zone = (await call("GET", `/zones?${new URLSearchParams({ name: domain }).toString()}`, Zones)).result.find((one) => one.name.toLowerCase() === domain && one.status === "active");
        if (!zone) continue;
        if (from === 0) throw new NameError("refused", `${domain} is a whole domain, and other things may live there. Choose a name below it, such as home.${domain}.`);
        return (known = { id: zone.id, name: domain });
      }
      throw new NameError("refused", `Cloudflare shows no active domain for ${name} with this token. It needs the permissions Zone Read and DNS Write for that domain.`);
    };
    const recordsOf = async (zone: string, name: string) => (await call("GET", `/zones/${zone}/dns_records?${new URLSearchParams({ name, per_page: "100" }).toString()}`, Records)).result.filter((one) => one.name.toLowerCase() === name);
    const clear = async (name: string) => {
      const { id } = await zoneOf(name);
      for (const record of await recordsOf(id, `_acme-challenge.${name}`)) if (record.type === "TXT" && record.comment === mark) await call("DELETE", `/zones/${id}/dns_records/${record.id}`, done);
    };
    return {
      point: async (name, home) => {
        const { id } = await zoneOf(name), type = home.includes(":") ? "AAAA" : "A";
        // The names below it are for single features. All is looked at before anything is changed.
        const wanted: { name: string; path: string; method: string }[] = [];
        for (const each of [name, `*.${name}`]) {
          const there = (await recordsOf(id, each)).filter((one) => ["A", "AAAA", "CNAME"].includes(one.type)), [first] = there;
          if (first && (there.length > 1 || first.type !== type || (first.comment !== mark && first.content !== home))) {
            throw new NameError("refused", `${each} leads somewhere else already. Delete its records of the kinds A, AAAA and CNAME at Cloudflare, or choose another name.`);
          }
          wanted.push({ name: each, method: first ? "PUT" : "POST", path: `/zones/${id}/dns_records${first ? `/${first.id}` : ""}` });
        }
        for (const { name: each, method, path } of wanted) await call(method, path, done, { type, name: each, content: home, ttl: 60, proxied: false, comment: mark });
      },
      prove: async (name, value) => {
        await clear(name);
        const { id } = await zoneOf(name);
        await call("POST", `/zones/${id}/dns_records`, done, { type: "TXT", name: `_acme-challenge.${name}`, content: `"${value}"`, ttl: 60, comment: mark });
      },
      clear,
    };
  },
};

/** deSEC is missing: it has given out no new names below dedyn.io since 2026-09-21 (https://talk.desec.io/t/dedyn-io-registration-suspended/1837, read on 2026-12-23). */
const services: { [S in NameService]?: Service } = { duckdns, cloudflare };
function serviceOf(service: NameService): Service {
  const found = services[service];
  if (!found) throw new UserError("unavailable", "This name service cannot be used at present, because it gives out no new names.");
  return found;
}

export const hostsOf = (service: NameService): string[] => services[service]?.hosts ?? [];
export const titleOf = (service: NameService): string => serviceOf(service).title;
export const fullName = (service: NameService, text: string): string => serviceOf(service).nameOf(text.trim().toLowerCase().replace(/\.$/, ""));
export function nameWork(service: NameService, tools: Tools): NameWork {
  const { hosts, work } = serviceOf(service);
  return { hosts, ...work(tools) };
}
