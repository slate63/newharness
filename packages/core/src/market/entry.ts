import type { ConnectorDraft, MarketEntry } from "@newharness/protocol";
import { z } from "zod";
import { isPrivateHost } from "../address/reach.ts";
import { cleanName, looksSecret } from "../connectors/config.ts";
import { firstOf, readable } from "../online/characters.ts";

type Wanted = ConnectorDraft["wanted"][number];

const text = z.string().nullish().transform((value) => value ?? "");
const flag = z.boolean().nullish().transform((value) => value === true);
const listOf = <Shape extends z.ZodType>(shape: Shape) => z.array(shape).nullish().transform((value) => value ?? []);
const Input = z.object({ description: text, isRequired: flag, isSecret: flag, value: text, default: text, variables: z.record(z.string(), z.object({ description: text, isRequired: flag, isSecret: flag, default: text })).nullish().transform((value) => value ?? {}) });
type Input = z.infer<typeof Input>;
const Argument = Input.extend({ type: z.string(), name: text, valueHint: text });
/** One entry as the registry format has it. What is not used here is left out, and what is wrong makes only this entry unusable. */
export const RegistryServer = z.object({
  name: z.string().min(3).max(300), title: text, description: text, version: text, websiteUrl: text,
  repository: z.object({ url: text }).nullish(),
  remotes: listOf(z.object({ type: z.string(), url: z.string(), headers: listOf(Input.extend({ name: z.string() })) })),
  packages: listOf(z.object({
    registryType: z.string(), registryBaseUrl: text, identifier: z.string(), version: text, transport: z.object({ type: z.string() }).nullish(),
    runtimeArguments: listOf(Argument), packageArguments: listOf(Argument), environmentVariables: listOf(Input.extend({ name: z.string() })),
  })),
});
export type RegistryServer = z.infer<typeof RegistryServer>;

/** Words of somebody else's on one line, without what nobody can see. */
export const line = (words: string, most: number): string => firstOf(readable(firstOf(words, 20 * most)).toWellFormed().replace(/\s+/g, " ").trim(), most).trimEnd();
/** An address that may be shown as a link, or nothing. */
function link(address: string): string {
  if (address.length > 500 || !URL.canParse(address)) return "";
  const url = new URL(address);
  return url.protocol === "https:" && !url.username && !url.password && !isPrivateHost(url.hostname) && url.href.length <= 500 ? url.href : "";
}
/** Said of an entry that cannot be used. */
class Unusable extends Error {}
const refuse = (why: string): never => { throw new Unusable(why); };
const odd = "It is described in a way that cannot be used here.";

const variable = /^[A-Za-z_]\w{0,99}$/;
/** What one draft asks the person for, and what it leaves out. */
class Asked {
  readonly wanted: Wanted[] = [];
  readonly leftOut: string[] = [];
  want(name: string, { description, isSecret, isRequired = true, default: initial }: Pick<Input, "description" | "isSecret" | "default"> & { isRequired?: boolean }): void {
    if (!variable.test(name) && !/^[\w!#$%&'*+.^`|~-]{1,100}$/.test(name)) refuse(odd);
    if (!this.wanted.some((each) => each.name === name)) this.wanted.push({ name, title: name, help: line(description, 300), secret: isSecret || looksSecret(name), required: isRequired, initial: line(initial, 1000) });
    if (this.wanted.length > 30) refuse("It asks for too many values.");
  }
  /** A fixed text, in which `{name}` stands for a value that the person gives. */
  fill(value: string, input: Input): string {
    if (value.length > 2000 || value !== readable(value) || value.includes("\n")) refuse(odd);
    // Ours for a value. In a text of somebody else's it would stand for one that nobody described.
    if (value.includes("${")) refuse(odd);
    return value.replace(/\{([^{}]*)\}/g, (whole, name: string) => {
      const described = Object.hasOwn(input.variables, name) ? input.variables[name] : undefined;
      if (!variable.test(name)) return described ? refuse(odd) : whole;
      this.want(name, { description: described?.description ?? "", isSecret: described?.isSecret ?? input.isSecret, default: described?.default ?? "" });
      return `\${${name}}`;
    });
  }
}
/** A value that the person gives under this name, with what the entry proposes. */
function given(asked: Asked, name: string, input: Input): string {
  asked.want(name, input);
  return `\${${name}}`;
}
const alsoTakes = (names: string[]): string[] => (names.length ? [`It can also take these, which are left out here: ${line(names.join(", "), 200)}. You can add them on its page.`] : []);

const unfinished = { bundleId: null, description: "" };

/** One address, without the keys that its publisher calls optional, and once more with them. */
function remoteDrafts(name: string, { url: address, headers }: RegistryServer["remotes"][number]): ConnectorDraft[] {
  const draft = (withKeys: boolean): ConnectorDraft => {
    const asked = new Asked(), plain: Record<string, string> = {}, secret: string[] = [];
    const url = asked.fill(address, Input.parse({}));
    const tried = url.replace(/\$\{\w+\}/g, "x");
    if (!URL.canParse(tried) || new URL(tried).protocol !== "https:") refuse("Its address does not start with https://.");
    const { hostname, username, password } = new URL(tried);
    if (isPrivateHost(hostname) || username || password) refuse("Its address is not one on the internet.");
    // Who gets the keys must stand there before anybody types one.
    if (!url.startsWith(`https://${new URL(tried).host}`)) refuse("Its address is different for each person. Its publisher's pages say what yours is.");
    for (const header of headers) {
      const { name: title, value, isSecret, isRequired } = header;
      if (!/^[\w-]{1,100}$/.test(title)) refuse(odd);
      if (value) plain[title] = asked.fill(value, header);
      else if (isRequired || (withKeys && isSecret)) { secret.push(title); asked.want(title, { ...header, isSecret: isSecret || looksSecret(title) }); } else asked.leftOut.push(title);
    }
    return { ...unfinished, name, transport: { type: "remote", url, headers: plain, secretHeaders: secret, clientId: "" }, wanted: asked.wanted, warnings: alsoTakes(asked.leftOut) };
  };
  return headers.some(({ value, isSecret, isRequired }) => !value && isSecret && !isRequired) ? [{ ...draft(false), warnings: [] }, draft(true)] : [draft(false)];
}

const usual: Record<string, { command: string; bases: string[]; identifier: RegExp }> = {
  npm: { command: "npx", bases: ["https://registry.npmjs.org"], identifier: /^(?:@[a-z0-9~-][\w.~-]*\/)?[a-z0-9~][\w.~-]*$/i },
  pypi: { command: "uvx", bases: ["https://pypi.org", "https://pypi.org/simple"], identifier: /^[a-z0-9](?:[\w.-]*[a-z0-9])?$/i },
};
const others: Record<string, string> = {
  oci: "It comes as a container image, which NewHarness does not run.", nuget: "It comes as a NuGet package, which NewHarness does not run.", cargo: "It comes as a Cargo package, which NewHarness does not run.",
  mcpb: "It comes as a bundle. Download it from its publisher and add it as a bundle.",
};
/** What a package becomes: one exact version, run like any other program that a person adds. */
function packageDraft(name: string, { registryType, registryBaseUrl, identifier, version, transport, runtimeArguments, packageArguments, environmentVariables }: RegistryServer["packages"][number]): ConnectorDraft {
  const from = Object.hasOwn(usual, registryType) ? usual[registryType] : undefined;
  if (!from) return refuse((Object.hasOwn(others, registryType) && others[registryType]) || "It comes as a kind of package that NewHarness does not run.");
  if (transport && transport.type !== "stdio") refuse("It runs as a server of its own, which NewHarness does not start.");
  if (registryBaseUrl && !from.bases.includes(registryBaseUrl.replace(/\/$/, ""))) refuse("Its package lies at a place that NewHarness does not install from.");
  if (!from.identifier.test(identifier) || identifier.length > 214) refuse(odd);
  if (!/^\d[\w.+-]{0,60}$/.test(version)) refuse("It does not name one exact version.");
  if (runtimeArguments.some((each) => !["-y", "--yes"].includes(each.value || each.name))) refuse("It needs special settings to start, which NewHarness does not pass on.");
  const asked = new Asked(), environment: Record<string, string> = {}, secretEnvironment: string[] = [], args: string[] = [];
  packageArguments.forEach((argument, index) => {
    const { type, name: title, value, default: initial, valueHint, isRequired } = argument;
    if (!["positional", "named"].includes(type) || (type === "named" && !/^-{0,2}[A-Za-z][\w.-]{0,60}$/.test(title))) refuse(odd);
    const own = (valueHint || title || `argument ${index + 1}`).replace(/^-+/, "").replace(/\W+/g, "_").toUpperCase();
    const word = value ? asked.fill(value, argument) : isRequired && (type === "positional" || valueHint || initial) ? given(asked, variable.test(own) ? own : `ARGUMENT_${index + 1}`, argument) : "";
    if (!word && (type === "positional" || valueHint || initial || !isRequired)) { asked.leftOut.push(title || valueHint || own); return; }
    if (type === "named") args.push(title);
    if (word) args.push(word);
  });
  for (const entry of environmentVariables) {
    const { name: title, value, default: initial, isRequired, isSecret } = entry;
    if (!variable.test(title)) refuse(odd);
    if (value) environment[title] = asked.fill(value, entry);
    else if (!isRequired) asked.leftOut.push(title);
    else if (isSecret || (looksSecret(title) && !initial)) { secretEnvironment.push(title); asked.want(title, { ...entry, isSecret: true }); } else environment[title] = given(asked, title, entry);
  }
  const what = from.command === "npx" ? ["-y", `${identifier}@${version}`] : [`${identifier}==${version}`];
  if (args.length > 50) refuse(odd);
  return { ...unfinished, name, transport: { type: "program", command: from.command, args: [...what, ...args], environment, secretEnvironment }, wanted: asked.wanted, warnings: alsoTakes(asked.leftOut) };
}

/** Who the registry says stands behind a name: `com.example/x` belongs to example.com, `io.github.someone/x` to someone at GitHub. */
export function publisherOf(name: string): string {
  const [space = ""] = name.split("/");
  const parts = space.split(".");
  return line(parts[0] === "io" && parts[1] === "github" && parts.length > 2 ? `github.com/${parts.slice(2).join(".")}` : parts.toReversed().join("."), 200);
}

/** One entry as a person sees it. Whatever it says, only addresses at https and exact versions of packages come out as something to add. */
export function readEntry(server: RegistryServer, deprecated: boolean): MarketEntry {
  const { name, title, description, version, websiteUrl, repository, remotes, packages } = server;
  const shown = line(title, 100) || line(name.split("/").at(-1) ?? name, 100), called = cleanName(shown);
  const drafts: ConnectorDraft[] = [];
  let problem = "";
  const attempt = (make: () => ConnectorDraft[]): boolean => {
    try { drafts.push(...make()); return true; } catch (error) {
      if (!(error instanceof Unusable)) throw error;
      problem ||= error.message;
      return false;
    }
  };
  const addresses = remotes.toSorted((a, b) => Number(b.type === "streamable-http") - Number(a.type === "streamable-http")).slice(0, 10);
  addresses.some((remote) => attempt(() => remoteDrafts(called, remote)));
  packages.toSorted((a, b) => Number(Object.hasOwn(usual, b.registryType)) - Number(Object.hasOwn(usual, a.registryType))).slice(0, 10).some((each) => attempt(() => [packageDraft(called, each)]));
  const [first] = drafts;
  const host = first?.transport.type === "remote" ? new URL(first.transport.url.replace(/\$\{\w+\}/g, "x")).host : undefined;
  return {
    id: line(name, 300), title: shown, summary: line(description, 400), publisher: publisherOf(name), repository: link(repository?.url ?? ""), site: link(websiteUrl), licence: "", version: line(version, 100),
    runs: (first ? first.transport.type === "program" : !addresses.length) ? "program" : "remote", hosts: host === undefined ? [] : [host],
    notes: deprecated ? ["Its publisher advises against using it any more."] : [],
    drafts, problem: drafts.length ? "" : problem || "It names neither an address nor a package.",
  };
}
