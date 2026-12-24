import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, renameSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { UserError } from "../../packages/core/src/errors.ts";
import type { BuiltInGitServices, GitRunner } from "../../packages/core/src/workspace/git/built-in.ts";
import { runGit } from "../../packages/engine/src/git.ts";
import { AskError, type Asks } from "../../packages/engine/src/wire.ts";
import { type EngineAsk, type EngineStat, gitResults } from "../../packages/protocol/src/engine.ts";

/** What the built-in git gets where a test needs no git host. */
export const withoutHost: Pick<BuiltInGitServices, "fetch" | "agent" | "waits" | "mostBytes"> = { fetch: () => { throw new Error("This test has no git host."); }, agent: "test", waits: () => {}, mostBytes: () => 1e9 };
type HostAsk = Extract<EngineAsk, { what: "host" }>;
/** Answers as a git host does that has this bare repository, with git's own program for it and no network. */
export const hosting = (bare: string) => ({ step, service }: HostAsk, body: Uint8Array): Uint8Array => {
  const name = `git-${service}-pack`;
  const all = execFileSync("git", ["http-backend"], { input: body, stdio: ["pipe", "pipe", "ignore"], maxBuffer: 1e9, env: {
    PATH: process.env.PATH ?? "", GIT_PROJECT_ROOT: dirname(bare), GIT_HTTP_EXPORT_ALL: "1", REMOTE_USER: "someone", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", CONTENT_LENGTH: String(body.length),
    PATH_INFO: `/${basename(bare)}/${step === "refs" ? "info/refs" : name}`, QUERY_STRING: step === "refs" ? `service=${name}` : "", REQUEST_METHOD: step === "refs" ? "GET" : "POST", CONTENT_TYPE: step === "refs" ? "" : `application/x-${name}-request`,
  } });
  const end = all.indexOf("\r\n\r\n");
  if (/^Status: [45]/m.test(all.subarray(0, end).toString())) throw new Error(all.toString().slice(0, 300));
  return all.subarray(end + 4);
};

/** Answers the program at once, straight from the disk. What may be reached is tested where the real answers are given. */
const answering = (root: string, host?: (ask: HostAsk, body: Uint8Array) => Uint8Array, mayWrite: (path: string) => boolean = () => true): Asks => ((ask: EngineAsk, bytes: Uint8Array = new Uint8Array()) => {
  if (ask.what === "host" && host) return { value: null, bytes: host(ask, bytes) };
  if (!("path" in ask)) throw new Error("Git needs only files.");
  if (ask.what === "stat" && !ask.path.startsWith("/workspace/")) return { value: null, bytes };
  if (!["stat", "list", "read", "readlink"].includes(ask.what) && !mayWrite(ask.path)) throw new AskError("EACCES", `${ask.path} is not yours to change.`);
  const at = join(root, ask.path.slice("/workspace".length));
  const statOf = (path: string): EngineStat => { const stat = lstatSync(path); return { kind: stat.isDirectory() ? "folder" : stat.isSymbolicLink() ? "link" : "file", bytes: stat.size, modifiedMs: stat.mtimeMs, changedMs: stat.ctimeMs, inode: stat.ino, executable: stat.isFile() && (stat.mode & 0o100) !== 0 }; };
  const act = (): { value: unknown; bytes?: Uint8Array } => {
    switch (ask.what) {
      case "stat": return { value: existsSync(at) ? statOf(at) : null };
      case "list": return { value: readdirSync(at).map((name) => ({ name, ...statOf(join(at, name)) })) };
      case "read": return { value: null, bytes: readFileSync(at).subarray(ask.from, (ask.from ?? 0) + (ask.length ?? 0)) };
      case "readlink": return { value: readlinkSync(at) };
      case "write": mkdirSync(dirname(at), { recursive: true }); writeFileSync(`${at}.part`, bytes, { mode: ask.executable ? 0o755 : 0o644 }); renameSync(`${at}.part`, at); return { value: { created: true } };
      case "link": mkdirSync(dirname(at), { recursive: true }); symlinkSync(ask.to ?? "", at); return { value: null };
      case "mkdir": mkdirSync(at, { recursive: true }); return { value: null };
      case "remove": if (lstatSync(at).isDirectory()) rmdirSync(at); else unlinkSync(at); return { value: null };
      default: throw new Error(`Git does not ask for "${ask.what}".`);
    }
  };
  try { return { bytes: new Uint8Array(), ...act() }; } catch (error) {
    const { code, message } = error as NodeJS.ErrnoException;
    throw code ? new AskError(code as AskError["code"], message) : error;
  }
}) as Asks;
/** Does each job in the test's own process. */
export const runHere = (host?: (ask: HostAsk, body: Uint8Array) => Uint8Array): GitRunner => async ({ root }, job) => {
  const outcome = await runGit({ git: job, folder: "/workspace" }, answering(root.host, host));
  if ("refusal" in outcome) throw new UserError(outcome.refusal.code, outcome.refusal.message);
  return gitResults[job.do].parse(outcome.value) as never;
};

/** Does what a command says after "git", in the test's own process. `errors` is what it says when it does not work. */
export async function wordsHere(root: string, args: string[], { folder = "/workspace", closed = [], mayWrite }: { folder?: string; closed?: string[]; mayWrite?: (path: string) => boolean } = {}): Promise<{ exitCode: number; output: string; errors: string }> {
  const outcome = await runGit({ git: { do: "words", args, closed }, folder }, answering(root, undefined, mayWrite));
  if ("refusal" in outcome) return { exitCode: 1, output: "", errors: outcome.refusal.message };
  const { exitCode, output } = gitResults.words.parse(outcome.value);
  return { exitCode, output: Buffer.from(output, "latin1").toString(), errors: "" };
}
