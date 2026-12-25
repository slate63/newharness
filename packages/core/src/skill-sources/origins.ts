import type { OpenedRepository, Params, Result, SkillScan } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import { gitHosts, type Repository } from "../git-hosts/index.ts";
import type { Services } from "../server/services.ts";
import { filesHash, type Followed } from "../skills/library.ts";
import { now } from "../storage/ids.ts";
import type { UserSpace } from "../users/space.ts";
import { type Copies, filesOf, licenceOf, skillsIn, within } from "./fetch.ts";
import { pickedSkills } from "./picked.ts";

/** One folder of a repository at one commit, and the branch or tag it was found on. */
type Place = Params<"skillSources.save">;
type Wanted = Place & { picked: string | null; updates: string | null };

const askMs = 60_000;
const moved = () => new UserError("not-found", "The author has moved or removed this skill. Your copy keeps working.");
const atHost = ({ address, repository }: Pick<Place, "address" | "repository">): Repository => ({ address, path: repository });
const sameFolder = (a: Pick<Place, "address" | "repository" | "folder">, b: Pick<Place, "address" | "repository" | "folder">) => a.address === b.address && a.repository === b.repository && a.folder === b.folder;

/** An address as `GitHosts.parse` reads it back. A folder is only ever given together with a branch or tag. */
function urlOf({ address, repository, ref, folder }: Omit<Place, "commit">): string {
  const encoded = (path: string) => path.split("/").map(encodeURIComponent).join("/");
  return `${address}/${encoded(repository)}${folder && ref ? `/tree/${encodeURIComponent(ref)}/${encoded(folder)}` : ref ? `#${encodeURIComponent(ref)}` : ""}`;
}
/** What a person may paste: an address without its beginning, or that of the SKILL.md itself. */
const tidied = (address: string): string => {
  const text = address.trim(), full = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
  return full.replace(/[?#].*$/, (end) => (end.startsWith("#") ? end : "")).replace(/^(.+?)\/blob\/(.+)\/SKILL\.md$/i, "$1/tree/$2");
};

/** Finds, shows and compares skills in the repositories of others. Each request to a git host is one that a person asked for. Nothing here installs anything. */
export class Origins {
  readonly #s: Services;
  readonly #copies: Copies;
  constructor(services: Services, copies: Copies) { this.#s = services; this.#copies = copies; }

  async #newest(space: UserSpace, place: Pick<Place, "address" | "repository" | "ref">): Promise<string> {
    const time = within(askMs);
    try { return (await gitHosts(this.#s).commitOf(space, atHost(place), place.ref, { purpose: "plugin", signal: time.signal })).commit; } finally { time.end(); }
  }

  async open(space: UserSpace, address: string): Promise<OpenedRepository> {
    const parsed = gitHosts(this.#s).parse(tidied(address));
    if (!parsed) throw new UserError("invalid", "That is not the address of a repository, such as https://github.com/owner/name. Download the skill and upload it.");
    const place = { address: parsed.repository.address, repository: parsed.repository.path, ref: parsed.ref, folder: parsed.folder };
    return this.read(space, { ...place, commit: await this.#newest(space, place) });
  }
  read(space: UserSpace, { address, repository, ref, folder, commit }: Place): Promise<OpenedRepository> {
    const place = { address, repository, ref, folder, commit };
    return this.#copies.use(space, { repository: atHost(place), commit }, async (copy) => ({ ...place, url: urlOf(place), skills: await skillsIn(copy, folder), readAt: now() }));
  }

  async stage(space: UserSpace, wanted: Params<"skillSources.stage">): Promise<SkillScan> {
    if (wanted.from === "repository") {
      const { from: _from, ...place } = wanted;
      return this.#stage(space, { ...place, picked: null, updates: null });
    }
    if (wanted.from === "picked") {
      const entry = pickedSkills(this.#s).find(({ name }) => name === wanted.name);
      if (!entry) throw new UserError("not-found", "This skill is not on the list any more.");
      const { address, repository, folder } = entry, place = { address, repository, folder, ref: null, updates: null };
      if (wanted.newest) return this.#stage(space, { ...place, commit: await this.#newest(space, place), picked: null });
      try { return await this.#stage(space, { ...place, commit: entry.commit, picked: entry.name }); } catch (error) {
        if (error instanceof UserError && error.code === "not-found") throw new UserError("not-found", "The author has removed this version.");
        throw error;
      }
    }
    const { id, origin } = this.#s.skills.library(space).get(wanted.skillId);
    if (!origin) throw new UserError("invalid", "This skill was not fetched from a repository, so there is no newer version to look for.");
    const entry = origin.picked !== null && !wanted.newest ? pickedSkills(this.#s).find(({ name }) => name === origin.picked) : undefined;
    if (entry) return this.#stage(space, { address: entry.address, repository: entry.repository, folder: entry.folder, ref: null, commit: entry.commit, picked: entry.name, updates: id });
    const { address, repository, folder, ref } = origin, place = { address, repository, folder, ref };
    return this.#stage(space, { ...place, commit: await this.#newest(space, place), picked: null, updates: id });
  }
  #stage(space: UserSpace, { address, repository, ref, folder, commit, picked, updates }: Wanted): Promise<SkillScan> {
    return this.#copies.use(space, { repository: atHost({ address, repository }), commit }, async (copy) => {
      const files = await filesOf(copy, folder);
      if (!files) throw updates === null ? new UserError("not-found", "There is no skill in this folder.") : moved();
      const hash = filesHash(files), { own, text } = await licenceOf(copy, files);
      if (text) files.LICENSE = text;
      return this.#s.skills.library(space).stageFiles(files, (folder || repository).split("/").at(-1) ?? "skill", {
        origin: { address, repository, folder, ref, commit, at: now(), picked }, hash, licence: own ? "own" : text ? "added" : "none", updates,
      });
    });
  }

  /** Which of the list a person has, and which hosts only administrators reach. Asks nobody. */
  picked(space: UserSpace, isListed: (host: string) => boolean): Result<"skillSources.picked"> {
    const list = pickedSkills(this.#s), have = this.#s.skills.library(space).followed().map(({ origin }) => origin);
    return {
      offline: this.#s.settings().offline, closed: [...new Set(list.map(({ address }) => new URL(address).hostname))].filter((host) => !isListed(host)),
      skills: list.map((entry) => ({ ...entry, added: have.some((origin) => sameFolder(origin, entry)) })),
    };
  }

  /** Each repository is asked once. Its files are fetched only when there is a commit that was not compared yet. */
  async newer(space: UserSpace): Promise<Result<"skillSources.newer">> {
    const library = this.#s.skills.library(space), all = library.followed(), problems: { name: string; text: string }[] = [];
    const failed = (skills: readonly Followed[], error: unknown) => {
      if (!(error instanceof UserError)) this.#s.config.log(`Newer versions of skills: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
      for (const { skill } of skills) problems.push({ name: skill.name, text: error instanceof UserError ? error.message : "Something went wrong inside the server." });
    };
    const byRepository = new Map<string, Followed[]>();
    for (const each of all) {
      const { origin } = each, entry = pickedSkills(this.#s).find(({ name }) => name === origin.picked);
      // A skill of the list follows the list, and a new list comes with the app. One that was taken off the list stays as it is.
      if (origin.picked !== null) { library.noteSeen(each, entry?.commit ?? origin.commit, entry !== undefined && entry.commit !== origin.commit); continue; }
      const key = JSON.stringify([origin.address, origin.repository, origin.ref]);
      byRepository.set(key, [...(byRepository.get(key) ?? []), each]);
    }
    for (const skills of byRepository.values()) {
      const { origin } = skills[0] as Followed;
      try {
        const commit = await this.#newest(space, origin), open = skills.filter((each) => each.origin.commit !== commit && each.seen !== commit);
        for (const each of skills) if (each.origin.commit === commit) library.noteSeen(each, commit, false);
        if (!open.length) continue;
        await this.#copies.use(space, { repository: atHost(origin), commit }, async (copy) => {
          for (const each of open) {
            try {
              const files = await filesOf(copy, each.origin.folder);
              if (!files) throw moved();
              library.noteSeen(each, commit, filesHash(files) !== each.hash);
            } catch (error) { failed([each], error); }
          }
        });
      } catch (error) { failed(skills, error); }
    }
    return { checked: all.length, newer: library.followed().filter(({ skill }) => skill.newer).length, problems };
  }
}
