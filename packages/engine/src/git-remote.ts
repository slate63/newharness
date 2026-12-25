import type { GitJob } from "@newharness/protocol/engine";
import { gitSays } from "@newharness/protocol/engine";
import type { Repository } from "./git.ts";
import { bytesOf, Refusal, textOf } from "./git-files.ts";
import { compare, letters } from "./git-objects.ts";
import { indexPack, joined, makePack } from "./git-pack.ts";
import type { Asks } from "./wire.ts";

/**
 * The talk with the git host, in the first version of git's protocol, which every host speaks. This program names no address: it hands over what is
 * to be asked, and the core knows where to and with which sign-in.
 */

type Service = "upload" | "receive";
type Host = { refs: Map<string, string>; /** The branch that is taken when nobody names one. */ usual: string | undefined; can: Set<string> };
const mostFiles = 100_000;
/** So many of the newest commits are named to the host, which leaves out what comes before them. */
const mostKnown = 256;
/** What git itself sends for "all of it". */
const everything = 0x7fffffff;
const nothing = "0".repeat(40);
const strange = () => new Refusal("unavailable", "The git host answered in a way that the built-in git does not know.");
/** What may become the name of a file in `.git`. */
export const isRefName = (name: string): boolean => name.length <= 250 && /^refs\/[^/]+\//.test(name) && !/[\s\p{C}~^:?*[\\\ufffd]|\.\.|\/\/|@\{|\/\.|[/.]$|\.lock(\/|$)/u.test(name);

const line = (text: string) => { const bytes = bytesOf(text); return joined([bytesOf((bytes.length + 4).toString(16).padStart(4, "0")), bytes]); };
const flush = bytesOf("0000");
/** Reads the lines of an answer one by one. Undefined is the mark that ends a part. */
class Lines {
  readonly #bytes: Uint8Array;
  #at = 0;
  constructor(bytes: Uint8Array) { this.#bytes = bytes; }
  get isOver(): boolean { return this.#at >= this.#bytes.length; }
  /** Whether the next line begins like this. */
  starts(text: string): boolean { return letters(this.#bytes.subarray(this.#at + 4, this.#at + 4 + text.length)) === text; }
  next(): Uint8Array | undefined {
    const size = letters(this.#bytes.subarray(this.#at, this.#at + 4));
    const length = /^[0-9a-f]{4}$/i.test(size) ? Number.parseInt(size, 16) : -1;
    if (length !== 0 && (length < 4 || this.#at + length > this.#bytes.length)) throw strange();
    this.#at += length || 4;
    return length ? this.#bytes.subarray(this.#at - length + 4, this.#at) : undefined;
  }
  text(): string | undefined {
    const bytes = this.next();
    const text = bytes && textOf(bytes).replace(/\n$/, "");
    if (text?.startsWith("ERR ")) throw new Refusal("unavailable", gitSays.git(`remote: ${text.slice(4)}`));
    return text;
  }
}
/** Takes the parts of an answer that carries several things at once apart. */
function sides(lines: Lines): { data: Uint8Array; said: string } {
  const parts: Uint8Array[] = [];
  let said = "";
  while (!lines.isOver) {
    const part = lines.next();
    if (!part) break;
    if (part[0] === 1) parts.push(part.subarray(1));
    else if (part[0] === 2) said = (said + textOf(part.subarray(1))).slice(-2000);
    else if (part[0] === 3) throw new Refusal("unavailable", gitSays.git(`remote: ${textOf(part.subarray(1))}`));
    else throw strange();
  }
  return { data: joined(parts), said };
}

export class Remote {
  readonly #repository: Repository;
  readonly #asks: Asks;
  constructor(repository: Repository, asks: Asks) { this.#repository = repository; this.#asks = asks; }
  #ask(step: "refs" | "pack", service: Service, body?: Uint8Array): Uint8Array { return this.#asks({ type: "ask", what: "host", step, service }, body).bytes; }

  #look(service: Service): Host {
    const lines = new Lines(this.#ask("refs", service));
    if (lines.text() !== `# service=git-${service}-pack` || lines.next() !== undefined) throw strange();
    const host: Host = { refs: new Map(), usual: undefined, can: new Set() };
    let oid: string | undefined;
    for (let text = lines.text(), isFirst = true; text !== undefined; text = lines.text(), isFirst = false) {
      const [named = "", can = ""] = text.split("\0");
      if (isFirst) host.can = new Set(can.split(" ").filter(Boolean));
      const [, its = "", name = ""] = /^([0-9a-f]{40}) (.+)$/.exec(named) ?? [];
      if (/^[0-9a-f]{64} /.test(named)) throw new Refusal("unavailable", "This repository is kept in a form that the built-in git does not know.");
      if (name === "HEAD") oid = its;
      else if (isRefName(name)) host.refs.set(name, its);
    }
    const [link] = [...host.can].flatMap((each) => (each.startsWith("symref=HEAD:refs/heads/") ? [each.slice("symref=HEAD:".length)] : []));
    const same = oid ? [...host.refs].filter(([name, its]) => its === oid && name.startsWith("refs/heads/")).map(([name]) => name) : [];
    const usual = link && isRefName(link) ? link : (same.find((name) => /\/(main|master)$/.test(name)) ?? same[0]);
    host.usual = usual?.slice("refs/heads/".length);
    return host;
  }
  #need(host: Host, ref: string): string {
    const oid = host.refs.get(ref);
    if (!oid) throw new Refusal("not-found", gitSays.git(`fatal: couldn't find remote ref ${ref}`));
    return oid;
  }
  #heads(host: Host): Map<string, string> { return new Map([...host.refs].flatMap(([name, oid]) => (name.startsWith("refs/heads/") ? [[name.slice("refs/heads/".length), oid] as const] : []))); }

  /** Brings these commits with all they need. `depth`: only so many of each line, unless the host sends less because we know the rest. */
  async #bring(host: Host, commits: Iterable<string>, depth: number | null): Promise<void> {
    const { objects, files } = this.#repository;
    const wanted: string[] = [];
    for (const oid of new Set(commits)) if (depth === everything || !(await objects.has(oid))) wanted.push(oid);
    if (!wanted.length) return;
    if (!host.can.has("side-band-64k") || ((depth !== null || objects.ends.size) && !host.can.has("shallow"))) throw strange();
    const wishes = ["side-band-64k", "ofs-delta", "no-progress"].filter((each) => host.can.has(each)).join(" ");
    const known = await this.#known();
    const answer = new Lines(this.#ask("pack", "upload", joined([
      ...wanted.map((oid, place) => line(`want ${oid}${place ? "" : ` ${wishes}`}\n`)), ...[...objects.ends].map((oid) => line(`shallow ${oid}\n`)), ...(depth === null ? [] : [line(`deepen ${depth}\n`)]), flush,
      ...known.map((oid) => line(`have ${oid}\n`)), line("done\n"),
    ])));
    const ends = new Set(objects.ends);
    if (depth !== null) for (let text = answer.text(); text !== undefined; text = answer.text()) {
      const [, sign, oid = ""] = /^(shallow|unshallow) ([0-9a-f]{40})$/.exec(text) ?? [];
      if (!sign) throw strange();
      if (sign === "unshallow") ends.delete(oid);
      // Of a commit that was here as a whole, what comes before it is here too.
      else if (ends.has(oid) || !(await objects.has(oid))) ends.add(oid);
    }
    // The host says so for every commit that it finds to be known, not only once.
    let answers = 0;
    while (answer.starts("NAK") || answer.starts("ACK ")) { answer.next(); answers++; }
    if (!answers) throw strange();
    const { data } = sides(answer);
    const { name, index, count } = indexPack(data);
    // The list comes last: without it, git does not see the rest.
    if (count) for (const [kind, bytes] of [["pack", data], ["idx", index]] as const) files.write(`.git/objects/pack/pack-${name}.${kind}`, bytes);
    objects.ends = ends;
    for (const oid of wanted) if (!(await objects.has(oid))) throw new Refusal("unavailable", "The git host did not send all that was asked for. Try again.");
  }
  /** The newest commits that are here. */
  async #known(): Promise<string[]> {
    const { objects } = this.#repository;
    const queue: { oid: string; at: number }[] = [];
    const met = new Set<string>();
    const add = async (oid: string) => { if (!met.has(oid)) { met.add(oid); queue.push({ oid, at: (await objects.commit(oid)).committedAt }); } };
    for (const folder of ["refs/heads", "refs/remotes/origin", "refs/newharness"]) for (const oid of objects.refs(folder).values()) await add(oid);
    const head = await objects.commitOf("HEAD");
    if (head) await add(head);
    const found: string[] = [];
    while (queue.length && found.length < mostKnown) {
      queue.sort((a, b) => a.at - b.at);
      const { oid } = queue.pop() as { oid: string };
      found.push(oid);
      for (const parent of (await objects.commit(oid)).parents) await add(parent);
    }
    return found;
  }

  async clone(branch: string | undefined, depth: number | null): Promise<void> {
    const { objects, files } = this.#repository;
    const host = this.#look("upload");
    files.makeFolder(".git/objects/pack");
    files.makeFolder(".git/refs/heads");
    const heads = this.#heads(host);
    const name = branch ?? host.usual;
    if (!heads.size && branch === undefined) { objects.setHead(name ?? "main"); return; }
    if (name === undefined) throw new Refusal("invalid", "The git host names no usual branch for this repository. Enter the one you want.");
    const commit = heads.get(name);
    if (!commit) throw new Refusal("not-found", gitSays.git(`fatal: Remote branch ${name} not found in upstream origin`));
    await this.#bring(host, [commit], depth);
    const tree = await objects.treeOf(commit);
    if (tree.size > mostFiles) throw new Refusal("unavailable", gitSays.tooLarge);
    objects.putRef(`refs/remotes/origin/${name}`, commit);
    if (name === host.usual) files.write(".git/refs/remotes/origin/HEAD", bytesOf(`ref: refs/remotes/origin/${name}\n`));
    objects.setRef(`refs/heads/${name}`, commit, "clone");
    objects.setHead(name);
    objects.note("HEAD", undefined, commit, "clone");
    await this.#repository.replace(new Map(), tree, name, "clone");
  }

  async fetch(all: boolean): Promise<void> {
    const { objects } = this.#repository;
    const host = this.#look("upload");
    const [heads, kept] = [this.#heads(host), objects.refs("refs/remotes/origin")];
    const isPartial = objects.ends.size > 0;
    if (all && isPartial) await this.#bring(host, heads.values(), everything);
    else {
      // What follows a branch we have must join up with it, however much that is. Of others the newest commits are enough.
      const [followed, others] = [[] as string[], [] as string[]];
      for (const [name, oid] of heads) (kept.has(`refs/remotes/origin/${name}`) ? followed : others).push(oid);
      await this.#bring(host, followed, null);
      await this.#bring(host, others, isPartial ? 50 : null);
    }
    // First what is gone, because a name can need the place of another.
    for (const ref of kept.keys()) if (ref !== "refs/remotes/origin/HEAD" && !heads.has(ref.slice("refs/remotes/origin/".length))) objects.dropRef(ref);
    for (const [name, oid] of heads) if (kept.get(`refs/remotes/origin/${name}`) !== oid) objects.putRef(`refs/remotes/origin/${name}`, oid);
  }
  async pull(branch: string, all: boolean): Promise<void> {
    const { objects } = this.#repository;
    const host = this.#look("upload");
    const theirs = this.#need(host, `refs/heads/${branch}`);
    await this.#bring(host, [theirs], all && objects.ends.size ? everything : null);
    objects.putRef(`refs/remotes/origin/${branch}`, theirs);
    const own = await objects.commitOf("HEAD");
    if (own === theirs || (own && (await compare(objects, [theirs], [own])).reaches(theirs))) return;
    if (own && !(await compare(objects, [own], [theirs])).reaches(own)) throw new Refusal("conflict", gitSays.parted);
    await this.#repository.replace(await objects.treeOf(own), await objects.treeOf(theirs), branch, "merge");
    objects.setRef(`refs/heads/${branch}`, theirs, "pull: Fast-forward");
    objects.note("HEAD", own, theirs, "pull: Fast-forward");
  }
  async fetchRef(ref: string, as: string, depth: number | null): Promise<string> {
    const { objects } = this.#repository;
    const host = this.#look("upload");
    const oid = this.#need(host, ref);
    // A depth would cut off the history of a workspace that has all of it.
    await this.#bring(host, [oid], objects.ends.size ? depth : null);
    objects.putRef(as, oid);
    const commit = await objects.commitOf(as);
    if (!commit) throw new Refusal("not-found", gitSays.noCommit);
    return commit;
  }

  /** `commit`: what goes to the host. Without it, the newest commit. */
  async push(branch: string, commit?: string): Promise<void> {
    const { objects } = this.#repository;
    const own = commit ?? (await objects.commitOf("HEAD"));
    if (!own) throw new Refusal("conflict", "There is no commit yet that could be pushed.");
    const host = this.#look("receive");
    const ref = `refs/heads/${branch}`;
    const theirs = host.refs.get(ref);
    if (theirs !== own) {
      if (theirs && !(await objects.has(theirs))) throw new Refusal("conflict", gitSays.behind(branch));
      if (theirs && !(await compare(objects, [own], [theirs])).onlyOurs) throw new Refusal("conflict", gitSays.behind(branch));
      if (theirs && !(await compare(objects, [theirs], [own])).reaches(theirs)) throw new Refusal("conflict", gitSays.parted);
      if (!host.can.has("report-status")) throw strange();
      const pack = makePack(await this.#missing(own, host));
      const wishes = ["report-status", "side-band-64k"].filter((each) => host.can.has(each)).join(" ");
      const answer = this.#ask("pack", "receive", joined([line(`${theirs ?? nothing} ${own} ${ref}\0 ${wishes}`), flush, pack]));
      const { data, said } = host.can.has("side-band-64k") ? sides(new Lines(answer)) : { data: answer, said: "" };
      const report = new Lines(data);
      const results: string[] = [];
      while (!report.isOver) { const text = report.text(); if (text === undefined) break; results.push(text); }
      const refused = results.find((text) => text.startsWith("ng ")) ?? results.find((text) => text.startsWith("unpack ") && text !== "unpack ok");
      if (refused || !results.includes(`ok ${ref}`)) throw new Refusal("unavailable", gitSays.git([said.trim().replace(/\s*\n\s*/g, " "), `! [remote rejected] ${branch}`, refused ? `(${refused.replace(`ng ${ref} `, "")})` : ""].filter(Boolean).join(" ")));
    }
    objects.putRef(`refs/remotes/origin/${branch}`, own);
  }
  /** Everything that the host lacks for a commit. */
  async #missing(commit: string, host: Host): Promise<{ type: string; bytes: Uint8Array }[]> {
    const { objects } = this.#repository;
    const theirs: string[] = [];
    for (const [name, oid] of host.refs) if (/^refs\/(heads|tags)\//.test(name)) { const its = (await objects.has(oid)) ? await objects.commitOf(oid) : undefined; if (its) theirs.push(its); }
    const { reaches } = await compare(objects, [commit], theirs);
    const [queue, found, had] = [[commit], new Set<string>(), new Set<string>()];
    while (queue.length) {
      const oid = queue.pop() as string;
      if (found.has(oid) || had.has(oid)) continue;
      if (reaches(oid)) { had.add(oid); continue; }
      if (objects.ends.has(oid)) throw new Refusal("conflict", "Only the newest commits are here, and the git host has none of them. Fetch all history first.");
      found.add(oid);
      queue.push(...(await objects.commit(oid)).parents);
    }
    const seen = new Set<string>();
    const all: { type: string; bytes: Uint8Array }[] = [];
    const walk = async (oid: string, keep: boolean): Promise<void> => {
      if (seen.has(oid)) return;
      seen.add(oid);
      const tree = await objects.read(oid);
      if (keep) all.push(tree);
      for (const { oid: its, mode } of objects.entriesOf(tree.bytes)) {
        if (mode === 0o40000) await walk(its, keep);
        else if (mode !== 0o160000 && !seen.has(its)) { seen.add(its); if (keep) all.push(await objects.read(its)); }
      }
    };
    for (const oid of had) await walk((await objects.commit(oid)).tree, false);
    for (const oid of found) { all.push(await objects.read(oid)); await walk((await objects.commit(oid)).tree, true); }
    return all;
  }

  async run(job: Extract<GitJob, { do: "clone" | "remote" | "fetchRef" }>): Promise<unknown> {
    if (job.do === "clone") await this.clone(job.branch, job.depth);
    else if (job.do === "fetchRef") return this.fetchRef(job.ref, job.as, job.depth);
    else if (job.action === "fetch") await this.fetch(job.all);
    else if (job.action === "pull") await this.pull(job.branch, job.all);
    else await this.push(job.branch, job.commit);
    return null;
  }
}
