import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Project, ProjectFile } from "@newharness/protocol";
import type { PrefixPart } from "../conversation/prefix.ts";
import { asSource, plainName } from "../conversation/source.ts";
import { tokensFor } from "../conversation/tokens.ts";
import { notFound, UserError } from "../errors.ts";
import { fittingName, numbered } from "../files/names.ts";
import { type Embedder, fromBlob, toBlob } from "../knowledge/embedder.ts";
import { mediaType } from "../knowledge/extract.ts";
import { readFile } from "../knowledge/read-file.ts";
import { cosine, lexicalScores, mergeRankings, rankByScore, terms } from "../search/rank.ts";
import type { Row } from "../storage/database.ts";
import { newId, now, sha256 } from "../storage/ids.ts";
import { isOutsideText } from "../storage/settings.ts";
import { queryWord, wordSet } from "../storage/words.ts";
import type { UserSpace } from "../users/space.ts";

const passageSize = 1100;
const overlap = 150;
const notesBudget = 1000;
/** Reference files are included whole only while they total under this share of the window. */
const wholeShare = 0.25;

export type Passage = { file: string; heading: string; text: string };

/** Splits text at headings and paragraphs, keeping a little of the previous passage. */
export function splitPassages(text: string): { heading: string; text: string }[] {
  const passages: { heading: string; text: string }[] = [];
  let heading = "";
  let current = "";
  const flush = () => { if (current.trim()) passages.push({ heading, text: current.trim() }); current = ""; };
  for (const block of text.split(/\n\s*\n/)) {
    const title = /^#{1,6}\s+(.+)/.exec(block.trim());
    if (title) { flush(); heading = (title[1] as string).slice(0, 200); }
    for (const part of block.length > passageSize ? (block.match(new RegExp(`[\\s\\S]{1,${passageSize}}(?:\\s|$)|[\\s\\S]{1,${passageSize}}`, "g")) ?? []) : [block]) {
      if (current.length + part.length > passageSize && current) { const tail = current.slice(-overlap).replace(/^\S*\s/, ""); flush(); current = tail; }
      current += `${current ? "\n\n" : ""}${part}`;
    }
  }
  flush();
  return passages;
}

const batch = 200;
const unfinished = "This file is still being read. If that does not end, add it again.";

export class Projects {
  readonly #embedder: Embedder;
  onChanged: (space: UserSpace, projectId: string) => void = () => {};
  constructor(embedder: Embedder) { this.#embedder = embedder; }

  #folder(space: UserSpace, id: string): string { return join(space.folder, "projects", id); }
  #file(row: Row): ProjectFile {
    return { id: String(row.id), name: String(row.name), mediaType: String(row.media_type), bytes: Number(row.bytes), tokens: tokensFor(Number(row.characters)), state: row.state as ProjectFile["state"], problem: String(row.problem), addedAt: String(row.added_at) };
  }
  #project(space: UserSpace, row: Row): Project {
    return {
      id: String(row.id), version: Number(row.version), name: String(row.name), instructions: String(row.instructions), notes: String(row.notes), memory: row.memory === 1, workspaceId: row.workspace_id === null ? null : String(row.workspace_id), createdAt: String(row.created_at), updatedAt: String(row.updated_at),
      files: space.db.all("SELECT * FROM project_files WHERE project_id = ? ORDER BY name", String(row.id)).map((file) => this.#file(file)),
    };
  }
  list(space: UserSpace): Project[] { return space.db.all("SELECT * FROM projects ORDER BY lower(name), name").map((row) => this.#project(space, row)); }
  get(space: UserSpace, id: string): Project {
    const row = space.db.get("SELECT * FROM projects WHERE id = ?", id);
    if (!row) throw notFound("project");
    return this.#project(space, row);
  }
  create(space: UserSpace, name: string, instructions: string): Project {
    const id = newId();
    space.db.run("INSERT INTO projects VALUES (?, 1, ?, ?, ?, ?, ?, '', 1)", id, sha256(name + instructions), now(), now(), name, instructions);
    return this.get(space, id);
  }
  update(space: UserSpace, id: string, change: { name?: string | undefined; instructions?: string | undefined; notes?: string | undefined; memory?: boolean | undefined; workspaceId?: string | null | undefined }): Project {
    const project = this.get(space, id);
    const next = { name: change.name ?? project.name, instructions: change.instructions ?? project.instructions, notes: change.notes ?? project.notes, memory: change.memory ?? project.memory, workspaceId: change.workspaceId === undefined ? project.workspaceId : change.workspaceId };
    space.db.run("UPDATE projects SET version = version + 1, hash = ?, updated_at = ?, name = ?, instructions = ?, notes = ?, memory = ?, workspace_id = ? WHERE id = ?", sha256(JSON.stringify(next)), now(), next.name, next.instructions, next.notes, next.memory ? 1 : 0, next.workspaceId, id);
    return this.get(space, id);
  }
  /** For a workspace that is being deleted. Says whether a project worked in it. */
  leaveWorkspace(space: UserSpace, workspaceId: string): boolean {
    const using = this.list(space).filter((project) => project.workspaceId === workspaceId);
    for (const { id } of using) this.update(space, id, { workspaceId: null });
    return using.length > 0;
  }
  delete(space: UserSpace, id: string): void {
    this.get(space, id);
    space.db.transaction(() => {
      for (const file of space.db.all("SELECT id FROM project_files WHERE project_id = ?", id)) this.#dropPassages(space, String(file.id));
      space.db.run("DELETE FROM projects WHERE id = ?", id);
    });
    rmSync(this.#folder(space, id), { recursive: true, force: true });
  }

  #dropPassages(space: UserSpace, fileId: string): void {
    space.db.run("DELETE FROM passages WHERE file_id = ?", fileId);
  }

  #storePassages(space: UserSpace, fileId: string, name: string, passages: { heading: string; text: string }[], first: number): void {
    if (!passages.length) return;
    space.db.run(`INSERT INTO passages (file_id, seq, heading, text, words) VALUES ${passages.map(() => "(?, ?, ?, ?, array_to_tsvector(string_to_array(?, ' ')))").join(", ")}`,
      ...passages.flatMap((passage, index) => [fileId, first + index, passage.heading, passage.text, wordSet(terms(`${name} ${passage.heading}\n${passage.text}`))]));
  }

  /** Adds or replaces a reference file, reads it, and indexes it. With `beside` it replaces none and gets a number where its name is taken. */
  async addFile(space: UserSpace, projectId: string, givenName: string, bytes: Buffer, { beside = false } = {}): Promise<ProjectFile> {
    this.get(space, projectId);
    const clean = basename(givenName.replace(/\\/g, "/")).replace(/\p{Cc}/gu, "");
    // With room for the number.
    let name = beside ? fittingName(clean, 190) : clean.slice(0, 200);
    if (!name || name === "." || name === "..") throw new UserError("invalid", "That file has no usable name.");
    const read = await readFile(bytes, name);
    // Reading can take a minute. A project that was deleted meanwhile must not get its folder back.
    this.get(space, projectId);
    const text = read.kind === "text" ? read.text : "";
    const problem = read.kind === "text" ? "" : read.kind === "failed" ? read.reason : read.kind === "scan" ? "This PDF holds pictures of pages, not text, so it cannot be searched." : read.kind === "image" ? "Pictures cannot be searched. Attach it to a message instead." : "This kind of file cannot be read as text.";
    const named = (file: string) => space.db.get("SELECT id FROM project_files WHERE project_id = ? AND name = ?", projectId, file);
    // Looked for only now, and nothing is waited for until the file is in, so that nobody else can take the name.
    if (beside) { const wanted = name; for (let copy = 2; named(name); copy++) name = numbered(wanted, copy); }
    const existing = named(name);
    const id = existing ? String(existing.id) : newId();
    const folder = join(this.#folder(space, projectId), "files", id);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(join(folder, "original"), bytes);
    writeFileSync(join(folder, "text"), text);
    const passages = splitPassages(text);
    const hash = sha256(bytes);
    const addedAt = now();
    // A large file has very many passages. They are stored some at a time, so that others are served in between, and the file is not ready until all are in.
    const finished = passages.length <= batch;
    space.db.transaction(() => {
      if (existing) this.#dropPassages(space, id);
      space.db.run("INSERT INTO project_files VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET media_type = excluded.media_type, bytes = excluded.bytes, characters = excluded.characters, state = excluded.state, problem = excluded.problem, hash = excluded.hash, added_at = excluded.added_at",
        id, projectId, name, mediaType(name), bytes.length, text.length, problem || !finished ? "unreadable" : "ready", problem || (finished ? "" : unfinished), hash, addedAt);
      this.#storePassages(space, id, name, passages.slice(0, batch), 0);
    });
    for (let start = batch; start < passages.length; start += batch) {
      await new Promise((resolve) => setImmediate(resolve));
      space.db.transaction(() => {
        // Replaced or removed meanwhile: whoever did that has the last word.
        if (!space.db.get("SELECT 1 AS one FROM project_files WHERE id = ? AND hash = ? AND added_at = ?", id, hash, addedAt)) throw new UserError("conflict", "The file was replaced or removed while it was being read.");
        this.#storePassages(space, id, name, passages.slice(start, start + batch), start);
        if (start + batch >= passages.length) space.db.run("UPDATE project_files SET state = 'ready', problem = '' WHERE id = ?", id);
      });
    }
    this.#touch(space, projectId);
    void this.embedMissing(space, projectId).catch(() => undefined);
    return this.#file(space.db.get("SELECT * FROM project_files WHERE id = ?", id) as Row);
  }
  #touch(space: UserSpace, id: string): void { space.db.run("UPDATE projects SET version = version + 1, updated_at = ? WHERE id = ?", now(), id); this.onChanged(space, id); }
  removeFile(space: UserSpace, projectId: string, fileId: string): void {
    if (!space.db.get("SELECT 1 AS one FROM project_files WHERE id = ? AND project_id = ?", fileId, projectId)) throw notFound("file");
    this.#dropPassages(space, fileId);
    space.db.run("DELETE FROM project_files WHERE id = ?", fileId);
    rmSync(join(this.#folder(space, projectId), "files", fileId), { recursive: true, force: true });
    this.#touch(space, projectId);
  }
  original(space: UserSpace, projectId: string, fileId: string): { name: string; path: string; mediaType: string } {
    const row = space.db.get("SELECT * FROM project_files WHERE id = ? AND project_id = ?", fileId, projectId);
    if (!row) throw notFound("file");
    return { name: String(row.name), mediaType: String(row.media_type), path: join(this.#folder(space, projectId), "files", fileId, "original") };
  }

  /** Vectors are optional: they are added when an embedding model is there, and made again if it changes. */
  async embedMissing(space: UserSpace, projectId: string): Promise<void> {
    for (;;) {
      // Asked each time, because it can be changed meanwhile. With the old name, what the new model made would always look out of date.
      const model = this.#embedder.model;
      if (!model) return;
      const rows = space.db.all("SELECT p.id, p.heading, p.text, f.name FROM passages p JOIN project_files f ON f.id = p.file_id WHERE f.project_id = ? AND (p.embedding_model IS NULL OR p.embedding_model <> ?) LIMIT 32", projectId, model);
      if (!rows.length) return;
      const result = await this.#embedder.embed(space.id, rows.map((row) => `${row.name}: ${row.heading}\n${row.text}`), "passage");
      if (!result) return;
      space.db.transaction(() => rows.forEach((row, index) => space.db.run("UPDATE passages SET embedding = ?, embedding_model = ? WHERE id = ?", toBlob(result.vectors[index] as Float32Array), result.model, row.id as number)));
      // Vectors that are remembered take no time, so others would never have a turn.
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  /** Passages with any of the words, best first. Rarity is counted over the whole project, not only over what was found. */
  #byWords(space: UserSpace, projectId: string, query: string): number[] {
    const wanted = [...new Set(terms(query))].slice(0, 40);
    if (!wanted.length) return [];
    const from = "FROM passages p JOIN project_files f ON f.id = p.file_id WHERE f.project_id = ?";
    const count = Number(space.db.get(`SELECT count(*) AS n ${from}`, projectId)?.n ?? 0);
    const frequency = new Map(wanted.map((word) => [word, Number(space.db.get(`SELECT count(*) AS n ${from} AND p.words @@ ?::tsquery`, projectId, queryWord(word))?.n ?? 0)]));
    // Where a common word is in very many passages, the ones with rare words are looked at first.
    const rare = wanted.filter((word) => frequency.get(word)).sort((a, b) => (frequency.get(a) ?? 0) - (frequency.get(b) ?? 0));
    const found = new Map<number, string>();
    for (const word of rare) {
      if (found.size >= 1000) break;
      for (const row of space.db.all(`SELECT p.id, p.heading, p.text, f.name ${from} AND p.words @@ ?::tsquery ORDER BY p.id LIMIT 1000`, projectId, queryWord(word))) found.set(Number(row.id), `${row.name} ${row.heading}\n${row.text}`);
    }
    const ids = [...found.keys()];
    return rankByScore(lexicalScores(query, [...found.values()], { count, frequency })).slice(0, 30).map((index) => ids[index] as number);
  }

  /** Full-text and embedding search, merged. */
  async search(space: UserSpace, projectId: string, query: string, count = 6): Promise<Passage[]> {
    let byMeaning: number[] = [];
    const asked = await this.#embedder.embed(space.id, [query], "query", AbortSignal.timeout(20_000));
    if (asked) {
      byMeaning = space.db.all("SELECT p.id, p.embedding FROM passages p JOIN project_files f ON f.id = p.file_id WHERE f.project_id = ? AND p.embedding_model = ?", projectId, asked.model)
        .map((row) => ({ id: Number(row.id), score: cosine(asked.vectors[0] as Float32Array, fromBlob(row.embedding)) })).sort((a, b) => b.score - a.score).slice(0, 30).map((entry) => entry.id);
    }
    // Nothing is waited for from here on, so what is found is still there when it is read.
    return mergeRankings([this.#byWords(space, projectId, query), byMeaning], count).map((id) => {
      const row = space.db.get("SELECT f.name, p.heading, p.text FROM passages p JOIN project_files f ON f.id = p.file_id WHERE p.id = ?", id) as Row;
      return { file: String(row.name), heading: String(row.heading), text: String(row.text) };
    });
  }

  prefixParts(space: UserSpace, projectId: string | null): PrefixPart[] {
    if (!projectId) return [];
    const project = this.get(space, projectId);
    return project.instructions.trim() ? [{ name: "Project instructions", text: `# Instructions for the project "${project.name}"\n\n${project.instructions.trim()}`, outside: isOutsideText(space.db, project.instructions) }] : [];
  }
  /** Notes, and the reference files whole or as a list, for the background message. */
  background(space: UserSpace, projectId: string | null, window: number): PrefixPart[] {
    if (!projectId) return [];
    const project = this.get(space, projectId);
    const parts: PrefixPart[] = [];
    if (project.notes.trim()) {
      const limit = Math.floor(notesBudget / 0.29);
      const notes = project.notes.trim();
      parts.push({ name: "Project notes", text: `<project-notes>\n${notes.length > limit ? `${notes.slice(0, limit)}\n[Shortened]` : notes}\n</project-notes>` });
    }
    const files = project.files.filter((file) => file.state === "ready");
    if (!files.length) return parts;
    const example = plainName(files[0]?.name ?? "");
    const total = files.reduce((sum, file) => sum + file.tokens, 0);
    if (total < window * wholeShare) {
      const texts = files.map((file) => asSource(file.name, readFileSync(join(this.#folder(space, projectId), "files", file.id, "text"), "utf8")));
      parts.push({ name: "Reference files", projectId, text: `The project's reference files follow. When you use one, name it in your answer in square brackets, like [${example}].\n\n${texts.join("\n\n")}` });
    } else {
      parts.push({ name: "Reference files", projectId, text: `This project has ${files.length} reference files, too large to include: ${files.slice(0, 150).map((file) => plainName(file.name)).join(", ")}${files.length > 150 ? ", and more" : ""}.\nBefore answering a question they may cover, search them with find, kind knowledge. Name the file you used in your answer in square brackets, like [${example}].` });
    }
    return parts;
  }
}
