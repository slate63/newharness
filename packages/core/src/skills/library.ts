import { closeSync, cpSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import type { Skill, SkillScan } from "@newharness/protocol";
import { unzipSync } from "fflate";
import { estimateTokens } from "../conversation/tokens.ts";
import { notFound, UserError } from "../errors.ts";
import type { Database } from "../storage/database.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import { loadTimeCommands, mapTools, type ParsedSkill, parseSkill } from "./format.ts";

const largestSkill = 50 * 1024 * 1024;
const mostFiles = 2000;
/** The specification asks for instructions under 5,000 tokens. */
const longInstructions = 5000;
type Source = Skill["source"];
/** A skill that something installed brings. It is there as long as that is, and nobody removes it by itself. */
export type BroughtSkill = {
  /** Its id without the source. */ id: string; parsed: ParsedSkill; hash: string;
  /** Its files, each with the place it has in the skill. The first is its `SKILL.md`. */ files: { path: string; host: string }[];
  /** What else an agreement to its commands is about, such as the files they can use. */ reaches: string;
};
export type LoadedSkill = Skill & { folder: string; parsed: ParsedSkill; brought?: BroughtSkill };

function files(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => relative(folder, join(entry.parentPath, entry.name))).sort();
}
function contentHash(folder: string): string {
  return sha256(files(folder).map((file) => `${file}\0${sha256(readFileSync(join(folder, file)))}`).join("\n"));
}
/** What the person agrees to when they let the commands of a skill run each time it loads. */
const agreedTo = (commands: readonly string[], brought?: BroughtSkill): string => sha256([...commands, ...(brought?.reaches ? [brought.reaches] : [])].join("\n"));
const isScript = (file: string) => /\.(py|js|mjs|cjs|ts|sh|bash|zsh|rb|pl|php|ps1|bat|cmd|exe|bin|so|dylib)$/i.test(file);

/** One person's skills: the ones they added, and the ones bundled with the app. Nothing else is ever read. */
export class SkillLibrary {
  readonly #db: Database;
  readonly #folder: string;
  readonly #bundled: string;
  readonly #parsed = new Map<string, { stamp: string; skill: ParsedSkill | string }>();

  readonly #brought: () => BroughtSkill[];
  readonly #offered: (offerId: string) => string | undefined;

  /** `offered` gives the hash of what is offered to this person now under an id. */
  constructor(db: Database, userFolder: string, bundledFolder: string, brought: () => BroughtSkill[] = () => [], offered: (offerId: string) => string | undefined = () => undefined) {
    this.#brought = brought;
    this.#offered = offered;
    this.#db = db;
    this.#folder = join(userFolder, "skills");
    this.#bundled = bundledFolder;
    rmSync(join(this.#folder, ".staged"), { recursive: true, force: true });
  }

  #place(source: Source, projectId: string | null): string { return source === "bundled" ? this.#bundled : source === "project" ? join(this.#folder, "projects", projectId ?? "") : join(this.#folder, "all"); }

  #parse(folder: string): ParsedSkill | string {
    let file: number;
    try { file = openSync(join(folder, "SKILL.md"), "r"); } catch (error) {
      return ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "") ? "There is no SKILL.md in this folder." : (error as Error).message;
    }
    // The stamp and the text come from the same open file, so they cannot belong to different ones.
    try {
      const stat = fstatSync(file);
      const stamp = `${stat.mtimeMs}:${stat.size}`;
      const cached = this.#parsed.get(folder);
      if (cached?.stamp === stamp) return cached.skill;
      let skill: ParsedSkill | string;
      try { skill = parseSkill(readFileSync(file, "utf8"), basename(folder)); } catch (error) { skill = (error as Error).message; }
      this.#parsed.set(folder, { stamp, skill });
      return skill;
    } finally { closeSync(file); }
  }

  /** Every skill, highest precedence first, with shadowed ones marked. */
  list(projectId: string | null): LoadedSkill[] {
    const found: LoadedSkill[] = [];
    const seen = new Map<string, string>();
    const places: [Source, string | null][] = [...(projectId ? [["project", projectId] as [Source, string]] : []), ["user", null], ["plugin", null], ["bundled", null]];
    const add = (source: Source, project: string | null, name: string, folder: string, parsed: ParsedSkill, brought?: BroughtSkill) => {
      const row = this.#db.get("SELECT * FROM skills WHERE source = ? AND coalesce(project_id, '') = ? AND name = ?", source, project ?? "", parsed.header.name);
      const shadowedBy = seen.get(parsed.header.name) ?? null;
      const enabled = row ? row.enabled === 1 : source === "bundled" || source === "plugin";
      if (!shadowedBy && enabled) seen.set(parsed.header.name, source);
      const { mapped, missing } = mapTools(parsed.header.allowedTools);
      const loadCommands = loadTimeCommands(parsed.instructions);
      const offeredNow = typeof row?.offer_id === "string" ? this.#offered(row.offer_id) : undefined;
      found.push({
        id: `${source}:${project ?? ""}:${name}`, name: parsed.header.name, description: parsed.header.description, source, projectId: project, enabled, pinned: row?.pinned === 1, shadowedBy,
        licence: parsed.header.license, compatibility: parsed.header.compatibility, argumentHint: parsed.header.argumentHint, tools: mapped, missingTools: missing, unsupported: parsed.header.unsupported,
        pathTriggers: parsed.header.pathTriggers, modelMayActivate: parsed.header.modelMayActivate, userMayActivate: parsed.header.userMayActivate, separateContext: parsed.header.separateContext,
        loadCommands, loadConsent: row?.load_consent === agreedTo(loadCommands, brought),
        tokens: estimateTokens(parsed.instructions), warnings: parsed.warnings, offer: offeredNow === undefined ? null : { id: String(row?.offer_id), newer: offeredNow !== row?.offer_hash }, folder, parsed, ...(brought && { brought }),
      });
    };
    for (const [source, project] of places) {
      if (source === "plugin") { for (const brought of this.#brought()) add(source, null, brought.id, dirname(brought.files[0]?.host ?? ""), brought.parsed, brought); continue; }
      const place = this.#place(source, project);
      if (!existsSync(place)) continue;
      for (const name of readdirSync(place).filter((entry) => !entry.startsWith(".")).sort()) {
        const folder = join(place, name);
        const parsed = this.#parse(folder);
        if (typeof parsed !== "string") add(source, project, name, folder, parsed);
      }
    }
    return found;
  }
  usable(projectId: string | null): LoadedSkill[] { return this.list(projectId).filter((skill) => skill.enabled && !skill.shadowedBy); }
  find(projectId: string | null, name: string): LoadedSkill | undefined { return this.usable(projectId).find((skill) => skill.name === name); }
  get(id: string): LoadedSkill {
    const [source, projectId] = id.split(":");
    const skill = this.list(source === "project" ? (projectId as string) : null).find((entry) => entry.id === id);
    if (!skill) throw notFound("skill");
    return skill;
  }
  files(id: string): { path: string; bytes: Buffer }[] {
    const { folder, brought } = this.get(id);
    return (brought?.files ?? files(folder).map((path) => ({ path, host: join(folder, path) }))).map(({ path, host }) => ({ path, bytes: readFileSync(host) }));
  }
  contents(id: string): { path: string; text: string | null }[] {
    return this.files(id).map(({ path, bytes }) => ({ path, text: bytes.length > 200_000 || bytes.subarray(0, 4000).includes(0) ? null : bytes.toString("utf8") }));
  }

  update(id: string, change: { enabled?: boolean | undefined; pinned?: boolean | undefined; loadConsent?: boolean | undefined }): LoadedSkill {
    const skill = this.get(id);
    const consent = change.loadConsent === undefined ? skill.loadConsent : change.loadConsent;
    this.#record(skill.source, skill.projectId, skill.name, skill.brought?.hash ?? contentHash(skill.folder), change.enabled ?? skill.enabled, change.pinned ?? skill.pinned, consent ? agreedTo(skill.loadCommands, skill.brought) : null);
    return this.get(id);
  }
  #record(source: Source, projectId: string | null, name: string, hash: string, enabled: boolean, pinned: boolean, consent: string | null): void {
    this.#db.run(
      `INSERT INTO skills (id, version, hash, updated_at, name, project_id, source, enabled, pinned, load_consent) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(source, coalesce(project_id, ''), name)
       DO UPDATE SET version = skills.version + 1, hash = excluded.hash, updated_at = excluded.updated_at, enabled = excluded.enabled, pinned = excluded.pinned, load_consent = excluded.load_consent`,
      newId(), hash, now(), name, projectId, source, enabled ? 1 : 0, pinned ? 1 : 0, consent);
  }
  uninstall(id: string): void {
    const skill = this.get(id);
    if (skill.source === "bundled") throw new UserError("refused", "Bundled skills cannot be removed. You can switch it off.");
    if (skill.brought) throw new UserError("refused", "This skill comes from a plugin. Remove the plugin, or switch the skill off.");
    rmSync(skill.folder, { recursive: true, force: true });
    this.#db.run("DELETE FROM skills WHERE source = ? AND coalesce(project_id, '') = ? AND name = ?", skill.source, skill.projectId ?? "", skill.name);
  }
  /** What was chosen for the skills of a plugin that is gone. */
  forgetBrought(start: string): void { this.#db.run("DELETE FROM skills WHERE source = 'plugin' AND starts_with(name, ?)", start); }
  removeProject(projectId: string): void {
    rmSync(join(this.#folder, "projects", projectId), { recursive: true, force: true });
    this.#db.run("DELETE FROM skills WHERE project_id = ?", projectId);
  }

  // Adding: everything is staged and scanned first; nothing is installed until the user confirms the scan.

  stageArchive(bytes: Uint8Array, fileName: string): SkillScan {
    let total = 0;
    let count = 0;
    let entries: Record<string, Uint8Array>;
    if (/\.md$/i.test(fileName)) entries = { "SKILL.md": bytes };
    else {
      try {
        entries = unzipSync(bytes, {
          filter: (file) => {
            total += file.originalSize;
            if (total > largestSkill || ++count > mostFiles) throw new UserError("invalid", "That archive is too large for a skill: at most 50 MB and 2,000 files.");
            return !file.name.endsWith("/") && !/(^|\/)(__MACOSX|\.DS_Store|\.git)(\/|$)/.test(file.name);
          },
        });
      } catch (error) { throw error instanceof UserError ? error : new UserError("invalid", "That file is not a zip archive. Upload a .zip or .skill file, or a folder."); }
    }
    return this.stageFiles(entries, basename(fileName).replace(/\.(zip|skill|md)$/i, ""));
  }
  stageFiles(entries: Record<string, Uint8Array>, fallbackName: string): SkillScan {
    const manifests = Object.keys(entries).filter((path) => /(^|\/)SKILL\.md$/i.test(path)).sort((a, b) => a.split("/").length - b.split("/").length);
    const manifest = manifests[0];
    if (!manifest) throw new UserError("invalid", "There is no SKILL.md in what you uploaded.");
    const base = dirname(manifest) === "." ? "" : `${dirname(manifest)}/`;
    const stagingId = newId();
    const name = (base ? basename(dirname(manifest)) : fallbackName).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "skill";
    const folder = join(this.#folder, ".staged", stagingId, name);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    for (const [path, content] of Object.entries(entries)) {
      if (base && !path.startsWith(base)) continue;
      const inner = path.slice(base.length);
      const target = resolve(folder, inner === "skill.md" ? "SKILL.md" : inner);
      if (!target.startsWith(folder + sep)) throw new UserError("invalid", `The archive holds an unsafe path: ${path}`);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
    return this.#scan(stagingId, folder);
  }
  #scan(stagingId: string, folder: string): SkillScan {
    const parsed = this.#parse(folder);
    if (typeof parsed === "string") { rmSync(dirname(folder), { recursive: true, force: true }); throw new UserError("invalid", parsed); }
    const all = files(folder);
    const { mapped, missing } = mapTools(parsed.header.allowedTools);
    const tokens = estimateTokens(parsed.instructions);
    return {
      stagingId, name: parsed.header.name, description: parsed.header.description, licence: parsed.header.license, files: all, scripts: all.filter(isScript), loadCommands: loadTimeCommands(parsed.instructions),
      tools: mapped, missingTools: missing, unsupported: parsed.header.unsupported, tokens, instructions: parsed.instructions,
      warnings: [...parsed.warnings, ...(tokens > longInstructions ? [`The instructions are about ${tokens} tokens; the specification asks for under ${longInstructions}. They will take a large share of a small window.`] : [])],
      replaces: this.list(null).some((skill) => skill.source === "user" && skill.name === parsed.header.name),
    };
  }
  /** Installs what was scanned, byte for byte. */
  install(stagingId: string, projectId: string | null): LoadedSkill {
    const staged = join(this.#folder, ".staged", stagingId);
    const folderName = /^[\w]+$/.test(stagingId) && existsSync(staged) ? readdirSync(staged)[0] : undefined;
    if (!folderName) throw new UserError("not-found", "That upload has expired. Upload the skill again.");
    const parsed = this.#parse(join(staged, folderName));
    if (typeof parsed === "string") throw new UserError("invalid", parsed);
    const source = projectId ? "project" : "user";
    const existing = this.list(projectId).find((skill) => skill.source === source && skill.name === parsed.header.name);
    if (existing) rmSync(existing.folder, { recursive: true, force: true });
    const target = join(this.#place(source, projectId), folderName);
    mkdirSync(dirname(target), { recursive: true });
    if (existsSync(target)) throw new UserError("conflict", `Another skill already uses the folder "${folderName}". Rename one of them.`);
    renameSync(join(staged, folderName), target);
    rmSync(staged, { recursive: true, force: true });
    // An update keeps the user's pin, but consent to load-time commands is given again if they changed.
    this.#record(source, projectId, parsed.header.name, contentHash(target), true, existing?.pinned ?? false, existing?.loadConsent && existing.loadCommands.join("\n") === loadTimeCommands(parsed.instructions).join("\n") ? sha256(existing.loadCommands.join("\n")) : null);
    // Another content under this name is no copy of an offer any more. Whoever takes an offer notes it afterwards.
    this.#db.run("UPDATE skills SET offer_id = NULL, offer_hash = NULL WHERE source = ? AND coalesce(project_id, '') = ? AND name = ?", source, projectId ?? "", parsed.header.name);
    return this.get(`${source}:${projectId ?? ""}:${folderName}`);
  }
  /** What is offered of a skill that the person has: all its files. */
  offerable(id: string): { name: string; description: string; hash: string; folder: string; files: { path: string; bytes: Uint8Array }[] } {
    const { source, name, description, folder } = this.get(id);
    if (source !== "user" && source !== "project") throw new UserError("refused", "You did not add this skill, so you cannot offer it.");
    return { name, description, hash: contentHash(folder), folder: basename(folder), files: this.files(id) };
  }
  /** The person's copy of an offer. */
  copyOf(offerId: string): LoadedSkill | undefined {
    const row = this.#db.get("SELECT source, project_id, name FROM skills WHERE offer_id = ? LIMIT 1", offerId);
    return row && this.list(row.project_id === null ? null : String(row.project_id)).find((skill) => skill.source === row.source && skill.name === row.name);
  }
  /** Adds a copy of what is offered, or puts it in place of the copy that is there. Another skill of the same name is never replaced. */
  takeOffer(offer: { id: string; hash: string }, archive: Uint8Array): void {
    const copy = this.copyOf(offer.id);
    const projectId = copy?.projectId ?? null;
    const { stagingId, name } = this.stageArchive(archive, "skill.zip");
    try {
      if (this.list(projectId).some((skill) => skill.id !== copy?.id && skill.source === (projectId ? "project" : "user") && skill.name === name)) throw new UserError("conflict", `You already have a skill named ${name}. Uninstall it first.`);
      if (copy && copy.name !== name) this.uninstall(copy.id);
      const installed = this.install(stagingId, projectId);
      if (copy && !copy.enabled) this.update(installed.id, { enabled: false });
      this.#db.run("UPDATE skills SET offer_id = ?, offer_hash = ? WHERE source = ? AND coalesce(project_id, '') = ? AND name = ?", offer.id, offer.hash, installed.source, projectId ?? "", name);
    } finally { this.discard(stagingId); }
  }
  discard(stagingId: string): void { if (/^\w+$/.test(stagingId)) rmSync(join(this.#folder, ".staged", stagingId), { recursive: true, force: true }); }

  createFromTemplate(name: string, description: string): SkillScan {
    const body = `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n# ${name}\n\nSay what to do, step by step.\n\n1. First step.\n2. Second step.\n\nMention any files in this folder and when to read or run them.\n`;
    return this.stageFiles({ [`${name}/SKILL.md`]: new TextEncoder().encode(body) }, name);
  }
  /** Copies one skill's files for a snapshot a conversation can keep using. */
  copyTo(skill: LoadedSkill, target: string): void {
    rmSync(target, { recursive: true, force: true });
    if (!skill.brought) return cpSync(skill.folder, target, { recursive: true, dereference: false });
    for (const { path, host } of skill.brought.files) { mkdirSync(dirname(join(target, path)), { recursive: true }); cpSync(host, join(target, path)); }
  }
}
